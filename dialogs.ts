import { randomUUID } from "node:crypto";
import type { Dialog, Page } from "playwright";
import type { PageDialog } from "./protocol.ts";

type Open = { id: string; page: Page; dialog: Dialog };

// A JavaScript dialog stops its page and every page that can script it, so a tab and its popups share one of these.
// Playwright dismisses dialogs itself unless someone listens. Listening keeps them open until they are answered.
export class Dialogs {
	private open: Open[] = [];
	private waiting = new Set<() => void>();
	private tabs = new Set<() => void>();

	watch(page: Page, wake: () => void) {
		this.tabs.add(wake);
		page.on("dialog", (dialog) => {
			this.open.push({ id: randomUUID(), page, dialog });
			for (const opened of this.waiting) opened();
			this.changed();
		});
		// A navigation that was already under way takes the old page's dialog with it.
		page.on("domcontentloaded", () => this.drop((entry) => entry.page === page));
		page.on("close", () => {
			this.tabs.delete(wake);
			this.drop((entry) => entry.page === page);
		});
	}

	private changed() {
		for (const wake of this.tabs) wake();
	}

	private drop(gone: (entry: Open) => boolean) {
		const before = this.open.length;
		this.open = this.open.filter((entry) => !gone(entry));
		if (this.open.length !== before) this.changed();
	}

	get current(): PageDialog | undefined {
		if (!this.open.length) return undefined;
		const { id, dialog } = this.open[0];
		return {
			id,
			type: dialog.type() as PageDialog["type"],
			message: dialog.message().slice(0, 4096),
			defaultValue: dialog.defaultValue().slice(0, 16384) || undefined,
		};
	}

	// Work that needs a stopped page only finishes after the answer. Resolves to false as soon as
	// a dialog is in the way; the work itself carries on.
	async settles(work: Promise<unknown>) {
		const { promise, resolve } = Promise.withResolvers<void>();
		if (this.open.length) resolve();
		this.waiting.add(resolve);
		try {
			return await Promise.race([work.then(() => true), promise.then(() => false)]);
		} finally {
			this.waiting.delete(resolve);
		}
	}

	// The id stops a late answer from reaching the page's next dialog.
	async answer(id: string, accept: boolean, text?: string) {
		const entry = this.open.find((item) => item.id === id);
		if (!entry) throw new Error("This dialog is no longer open.");
		this.drop((item) => item === entry);
		const { dialog } = entry;
		await (accept ? dialog.accept(dialog.type() === "prompt" ? text : undefined) : dialog.dismiss());
	}
}
