import { randomUUID } from "node:crypto";
import type { Command, Network, Reply, Scope } from "./protocol.ts";
import { type RemoteHost, remoteProxy } from "./remote-proxy.ts";

type Proxy = Awaited<ReturnType<typeof remoteProxy>>;
type Profile = {
	run(scope: Scope, command: Command): Promise<Reply>;
	waitForChange(conversation: string, since: number): Promise<void> | undefined;
	close(): Promise<void>;
};
export type RemoteProfile = { proxy: Proxy["proxy"]; dispose(): void };
type Grant = { scope: Scope; id: string; network: Network; tunnel?: Proxy; profile?: Profile; ready: boolean };

export function sameLocation(a: Scope, b: Scope) {
	return (
		a.machine === b.machine && a.project === b.project && a.folder === b.folder && a.conversation === b.conversation
	);
}

// A grant belongs to one location, one live machine connection and one temporary profile. It isn't a tool permission.
export class RemoteBrowsers {
	private grants = new Map<string, Grant>();

	waitForChange(scope: Scope, since: number) {
		const entry = this.grants.get(scope.conversation);
		if (entry?.ready && sameLocation(entry.scope, scope))
			return entry.profile?.waitForChange(scope.conversation, since);
	}

	private async drop(entry: Grant) {
		if (this.grants.get(entry.scope.conversation) !== entry) return;
		this.grants.delete(entry.scope.conversation);
		await entry.profile?.close();
	}

	async close() {
		await Promise.all(Array.from(this.grants.values(), (entry) => this.drop(entry)));
	}

	async run(
		scope: Scope,
		command: Command,
		reach: (() => Promise<RemoteHost>) | undefined,
		grant: string | undefined,
		create: (remote: RemoteProfile) => Profile,
		control: { controller: AbortController; resume(): Promise<void> },
	): Promise<Reply | undefined> {
		const { conversation, machine, agent } = scope;
		const entry = this.grants.get(conversation);
		const changed = new Error("Browser location changed or SSH connection ended. Reconnect in the browser pane.");
		if (entry && !sameLocation(entry.scope, scope)) {
			await this.drop(entry);
			throw changed;
		}
		if (!machine) {
			if (grant !== undefined || command.action === "connect" || command.action === "disconnect") throw changed;
			return;
		}
		if (command.action === "connect") {
			const { network } = command;
			if (
				agent ||
				scope.participant ||
				scope.locked ||
				scope.grant ||
				entry ||
				!reach ||
				command.machine !== machine ||
				grant !== machine ||
				(network !== "follow" && network !== "local")
			)
				throw changed;
			const pending: Grant = { scope, id: randomUUID(), network, ready: false };
			this.grants.set(conversation, pending);
			try {
				const tunnel = await remoteProxy(reach, network, () => {
					void this.drop(pending);
				});
				pending.tunnel = tunnel;
				if (this.grants.get(conversation) !== pending) {
					tunnel.close();
					throw changed;
				}
				pending.profile = create({
					proxy: tunnel.proxy,
					dispose: () => {
						if (this.grants.get(conversation) === pending) this.grants.delete(conversation);
						tunnel.close();
					},
				});
				await pending.profile.run(scope, { action: "new" });
				if (this.grants.get(conversation) !== pending) throw changed;
				pending.ready = true;
				return {};
			} catch {
				await this.drop(pending);
				throw new Error("Cannot open the browser. Check the SSH connection and Chromium.");
			}
		}
		if (!entry?.ready || !entry.profile) {
			if (!agent && command.action === "state" && grant === undefined)
				return {
					remote: { machine, name: scope.machineName ?? machine, paused: control.controller.signal.aborted },
				};
			if (!agent && command.action === "resume" && grant === machine && !entry) {
				await control.resume();
				return {};
			}
			throw new Error("The owner must approve the network in the browser pane first.");
		}
		if (!agent && (command.action !== "state" || grant !== undefined) && grant !== entry.id) throw changed;
		if (command.action === "disconnect") {
			await this.drop(entry);
			return {};
		}
		if (["desktop", "returnToPane", "upload", "download", "saveImage"].includes(command.action))
			throw new Error("Desktop sign-in and file transfers are unavailable over SSH.");
		if (command.action === "share") throw new Error("Sharing is unavailable over SSH.");
		if (command.action === "navigate" || command.action === "new") {
			const url = command.url && URL.parse(command.url);
			if (command.url && (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password))
				throw new Error("Use an HTTP or HTTPS address without credentials.");
		}
		try {
			if (!reach || !entry.tunnel) throw changed;
			await entry.tunnel.check(reach);
			if (this.grants.get(conversation) !== entry) throw changed;
		} catch {
			await this.drop(entry);
			throw changed;
		}
		const reply = await entry.profile.run(scope, command);
		if (this.grants.get(conversation) !== entry) throw changed;
		if (reply.state)
			reply.state.remote = { network: entry.network, name: scope.machineName ?? machine, id: entry.id };
		if (reply.context) reply.context.noSave = true;
		return reply;
	}
}
