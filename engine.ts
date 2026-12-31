import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { BrowserContext, CDPSession, chromium, Dialog, Page } from "playwright";
import { diagnostics, pageAction } from "./browser-page.ts";
import type { BrowserState, Command, Point, Reply, Scope, Viewport } from "./protocol.ts";

// Before a pane connects, agent-only tabs still need a deterministic viewport.
const viewport = { width: 1280, height: 800 };
const idleTimeout = 30 * 60 * 1000;
let revision = 0;

class Tab {
	readonly id = randomUUID();
	readonly page: Page;
	readonly logs: ReturnType<typeof diagnostics>;
	session?: Promise<CDPSession>;
	timer?: NodeJS.Timeout;
	frame?: string;
	revision = 0;
	fitPane = true;
	scroll?: Point;
	// A pending JavaScript dialog (alert/confirm/prompt/beforeunload). While one is open it blocks the
	// page; Playwright only auto-dismisses dialogs when no listener is registered, so holding the
	// dialog here keeps it open until a human or agent answers it.
	dialog?: Dialog;
	// Last title read successfully. An open dialog blocks the page's JS, so page.title() would
	// hang while one is showing; fall back to this cached value until the dialog is answered.
	title = "";
	private dialogWaiters = new Set<() => void>();

	constructor(page: Page, paused: () => boolean) {
		this.page = page;
		this.logs = diagnostics(page, paused);
		page.on("dialog", (dialog) => {
			this.dialog = dialog;
			const waiters = [...this.dialogWaiters];
			this.dialogWaiters.clear();
			for (const notify of waiters) notify();
		});
	}

	// Resolve as soon as a dialog is open on this tab (immediately if one already is), so a page
	// action that triggers one can report it at once instead of hanging until it times out.
	whenDialogOpens(signal: AbortSignal): Promise<void> {
		if (this.dialog) return Promise.resolve();
		return new Promise((resolve, reject) => {
			if (signal.aborted) return reject(signal.reason);
			const notify = () => {
				signal.removeEventListener("abort", onAbort);
				resolve();
			};
			const onAbort = () => {
				this.dialogWaiters.delete(notify);
				reject(signal.reason);
			};
			this.dialogWaiters.add(notify);
			signal.addEventListener("abort", onAbort, { once: true });
		});
	}

	async currentTitle() {
		if (this.dialog) return this.title;
		this.title = await this.page.title().catch(() => this.title);
		return this.title;
	}

	async answerDialog(accept: boolean, text?: string) {
		const dialog = this.dialog;
		if (!dialog) throw new Error("No dialog is open on this tab");
		this.dialog = undefined;
		if (accept) await dialog.accept(text);
		else await dialog.dismiss();
	}

	async resize({ width, height }: Viewport) {
		if (![width, height].every((size) => Number.isInteger(size) && size >= 100 && size <= 4096))
			throw new Error("Viewport dimensions must be integers between 100 and 4096");
		const current = this.page.viewportSize();
		if (current?.width === width && current.height === height) return;
		await this.page.setViewportSize({ width, height });
		const session = await this.session;
		await session?.send("Emulation.setVisibleSize", { width, height });
	}

	// Only encode frames for panes that are actively watching. CDP can keep
	// pushing a full stream even for a hidden, animated tab.
	async watch() {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.stop(), 3000).unref();
		this.session ??= this.start();
		await this.session;
	}

	private async start() {
		const session = await this.page.context().newCDPSession(this.page);
		// Chromium can clamp the backing window to 500 px while the page itself
		// reports 390 px. Match the screencast surface to the input coordinate space.
		await session.send("Emulation.setVisibleSize", this.page.viewportSize() ?? viewport);
		session.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
			void session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
			const size = this.page.viewportSize();
			// The native window can finish resizing after setVisibleSize and restore
			// Chromium's minimum width. Correct the surface before showing that frame.
			if (size && (metadata.deviceWidth !== size.width || metadata.deviceHeight !== size.height)) {
				void session.send("Emulation.setVisibleSize", size).catch(() => {});
				return;
			}
			this.frame = data;
			this.scroll = { x: metadata.scrollOffsetX, y: metadata.scrollOffsetY };
			this.revision = ++revision;
		});
		await session.send("Page.startScreencast", { format: "jpeg", quality: 80 });
		return session;
	}

	stop() {
		clearTimeout(this.timer);
		void this.session?.then((session) => session.detach()).catch(() => {});
		this.session = undefined;
		this.frame = undefined;
		this.scroll = undefined;
		this.revision = 0;
	}
}

type Group = { tabs: Tab[]; active?: Tab; opening?: Promise<void>; agents: number };

// A persistent Chromium profile can only be opened once. Conversations have
// independent tab groups, but share authentication and the human takeover gate.
class Project {
	private groups = new Map<string, Group>();
	private context?: Promise<BrowserContext>;
	private blank?: Page;
	private timer?: NodeJS.Timeout;
	private closing?: Promise<void>;
	private expired = false;
	private access = new AbortController();
	private launch: () => Promise<BrowserContext>;
	private idleMs: number;

	constructor(launch: () => Promise<BrowserContext>, idleMs: number) {
		this.launch = launch;
		this.idleMs = idleMs;
	}

	private touch() {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			void this.close();
		}, this.idleMs).unref();
	}

	async close() {
		if (this.closing) return this.closing;
		clearTimeout(this.timer);
		this.expired = true;
		this.blank = undefined;
		this.groups.clear();
		const context = this.context;
		this.context = undefined;
		if (context) {
			this.closing = context.then((value) => value.close());
			try {
				await this.closing;
			} finally {
				this.closing = undefined;
			}
		}
	}

	private track(group: Group, page: Page) {
		const tab = new Tab(page, () => this.access.signal.aborted);
		group.tabs.push(tab);
		group.active = tab;
		page.on("popup", (popup) => this.track(group, popup));
		page.on("close", () => {
			tab.stop();
			group.tabs.splice(group.tabs.indexOf(tab), 1);
			if (group.active === tab) group.active = group.tabs.at(-1);
		});
	}

	private launchContext() {
		const launching = this.launch()
			.then((context) => {
				context.setDefaultTimeout(10_000);
				context.setDefaultNavigationTimeout(30_000);
				this.blank = context.pages()[0];
				context.once("close", () => {
					if (this.context !== launching) return;
					this.context = undefined;
					this.blank = undefined;
				});
				return context;
			})
			.catch((error) => {
				if (this.context === launching) this.context = undefined;
				throw error;
			});
		return launching;
	}

	private async create(group: Group) {
		this.context ??= this.launchContext();
		const context = await this.context;
		const blank = this.blank;
		this.blank = undefined;
		this.track(group, blank ?? (await context.newPage()));
	}

	private async state(group: Group, since?: number, watch = false): Promise<BrowserState> {
		const active = group.active;
		if (watch) await active?.watch();
		const tabs = await Promise.all(
			group.tabs.map(async (tab) => ({
				id: tab.id,
				title: await tab.currentTitle(),
				url: tab.page.url(),
			})),
		);
		return {
			tabs,
			active: active?.id ?? "",
			fitPane: active?.fitPane ?? true,
			viewport: active?.page.viewportSize() ?? viewport,
			control: this.access.signal.aborted ? "human" : group.agents ? "agent" : "idle",
			revision: active?.revision ?? 0,
			scroll: active?.scroll,
			frame: watch && active?.revision !== since ? active?.frame : undefined,
			dialog: active?.dialog
				? {
						type: active.dialog.type() as "alert" | "confirm" | "prompt" | "beforeunload",
						message: active.dialog.message(),
						defaultValue: active.dialog.defaultValue() || undefined,
					}
				: undefined,
		};
	}

	async run(scope: Scope, command: Command): Promise<Reply> {
		const { agent, conversation } = scope;
		const { action } = command;
		if (agent && ["state", "takeover", "resume", "install", "fit"].includes(action))
			throw new Error("This action is reserved for the browser owner");
		if (this.closing) await this.closing;
		const signal = agent ? this.access.signal : undefined;
		signal?.throwIfAborted();
		const poll = !agent && (action === "state" || action === "diagnostics");
		if (!poll) this.touch();
		if (action === "resume") {
			if (this.access.signal.aborted) {
				const tabs = [...this.groups.values()].flatMap((group) => group.tabs);
				await Promise.all(
					tabs.map((tab) => tab.page.evaluate(() => performance.clearResourceTimings()).catch(() => {})),
				);
				for (const group of this.groups.values()) {
					for (const tab of group.tabs) {
						tab.stop();
						tab.logs.clearPrivate();
					}
				}
				this.access = new AbortController();
			}
			return {};
		}
		if (!agent && !poll && action !== "tabs")
			this.access.abort(new Error("Browser under human control. Wait for the owner to resume."));
		if (action === "takeover") return {};
		const group: Group = this.groups.get(conversation) ?? { tabs: [], agents: 0 };
		if (this.expired && poll) return command.action === "state" ? { state: await this.state(group) } : { result: [] };
		this.expired = false;
		if (agent) group.agents++;
		try {
			const first = !this.groups.has(conversation);
			if (first) {
				this.touch();
				this.groups.set(conversation, group);
				group.opening = this.create(group).catch((error) => {
					this.groups.delete(conversation);
					throw error;
				});
			}
			await group.opening;
			signal?.throwIfAborted();
			if (!first && (action === "new" || (action === "navigate" && !group.active))) await this.create(group);
			signal?.throwIfAborted();
			return await this.act(group, command, scope.folder, signal);
		} finally {
			if (agent) group.agents--;
			// Never deliver an answer (including an error containing page content)
			// from an operation that was still in flight when the user took over.
			signal?.throwIfAborted();
		}
	}

	private async act(group: Group, command: Command, folder: string, signal?: AbortSignal): Promise<Reply> {
		if (command.action === "state") {
			if (group.active?.fitPane && command.pane) await group.active.resize(command.pane);
			return { state: await this.state(group, command.since, true) };
		}
		if (command.action === "tabs") return { result: await this.state(group) };
		if (command.action === "switch" || command.action === "close") {
			const tab = group.tabs.find((tab) => tab.id === command.tab);
			if (!tab) throw new Error("Tab not found in this conversation");
			if (command.action === "close") await tab.page.close();
			else group.active = tab;
			return { result: await this.state(group) };
		}
		const tab = group.active;
		if (!tab) throw new Error("Open a new browser tab first");
		if (command.action === "dialog") {
			await tab.answerDialog(command.accept, command.text);
			return { result: await this.state(group) };
		}
		if (command.action === "diagnostics") return { result: tab.logs.read(command.panel) };
		if (command.action === "fit") {
			tab.fitPane = true;
			return {};
		}
		if (command.action === "resize") {
			await tab.resize(command);
			tab.fitPane = false;
			return { result: tab.page.viewportSize() };
		}
		// Run the page action, but if it pops a JavaScript dialog the page blocks until the dialog is
		// answered. Report the open dialog to the caller at once — so an agent or human knows to answer
		// it — rather than making them wait for the action to time out.
		const bail = new AbortController();
		const action = pageAction(tab.page, command, folder, signal);
		const settled = action.then(
			() => false,
			() => false,
		);
		void settled.then(() => bail.abort());
		const opened = tab.whenDialogOpens(bail.signal).then(
			() => true,
			() => false,
		);
		if (await Promise.race([settled, opened])) {
			const dialog = tab.dialog;
			throw new Error(
				dialog
					? `A ${dialog.type()} dialog is waiting: "${dialog.message()}". Answer it with the dialog action before continuing.`
					: "A dialog is waiting. Answer it with the dialog action before continuing.",
			);
		}
		return action;
	}
}

export class BrowserEngine {
	private projects = new Map<string, Project>();
	private root: string;
	private chromium: typeof chromium;
	private idleMs: number;
	constructor(root: string, browser: typeof chromium, idleMs = idleTimeout) {
		this.root = root;
		this.chromium = browser;
		this.idleMs = idleMs;
	}
	async run(scope: Scope, command: Command): Promise<Reply> {
		let project = this.projects.get(scope.project);
		if (!project) {
			const profile = join(this.root, createHash("sha256").update(scope.project).digest("hex"));
			project = new Project(
				() =>
					this.chromium.launchPersistentContext(profile, {
						channel: "chromium",
						chromiumSandbox: true,
						viewport,
						headless: true,
					}),
				this.idleMs,
			);
			this.projects.set(scope.project, project);
		}
		return project.run(scope, command);
	}
	async close() {
		await Promise.all([...this.projects.values()].map((project) => project.close()));
		this.projects.clear();
	}
}
