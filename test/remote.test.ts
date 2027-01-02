/// <reference lib="esnext.disposable" />
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { ThingId } from "@earendil-works/pi-roam/v1";
import { Connection, piEnvDaemons } from "@earendil-works/pi-roam/v1/server";
import { chromium } from "playwright";
import { BrowserEngine } from "../engine.ts";
import type { Command, Scope } from "../protocol.ts";
import { remoteProxy } from "../remote-proxy.ts";

function hotReload(server: Server) {
	server.on("upgrade", (req, socket) => {
		assert.equal(req.headers["proxy-authorization"], undefined);
		assert.equal(req.url, "/reload");
		const accept = createHash("sha1")
			.update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
			.digest("base64");
		socket.on("error", () => socket.destroy());
		socket.write(
			`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
		);
		// Simulate a hot reload notification after the browser subscribes.
		socket.once("data", () => socket.end(Buffer.from([0x81, 2, 79, 75])));
	});
}

function subscribe(url: string) {
	return `new Promise((resolve,reject)=>{
		const ws=new WebSocket(${JSON.stringify(url)});
		ws.onopen=()=>ws.send("subscribe");
		ws.onerror=()=>reject(Error("WebSocket failed"));
		ws.onmessage=event=>resolve(event.data);
	})`;
}

async function fixture(t: TestContext) {
	// TestContext.after runs in registration order. Release all profile and
	// working-directory handles before removing the fixture on Windows.
	const cleanup = new AsyncDisposableStack();
	t.after(() => cleanup.disposeAsync());
	const home = await mkdtemp(join(tmpdir(), "browser-ssh-"));
	// Windows can briefly retain the helper’s working directory after connection.close().
	cleanup.defer(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
	const daemon = piEnvDaemons().local;
	assert.ok(daemon);
	const connection = new Connection({ command: [daemon] });
	cleanup.defer(() => connection.close());
	const hits: string[] = [];
	const secondary: string[] = [];
	const second = createServer((req, res) => {
		secondary.push(req.url!);
		assert.equal(req.headers["proxy-authorization"], undefined);
		res.setHeader("Access-Control-Allow-Origin", "*");
		res.end();
	});
	cleanup.defer(() => {
		second.close();
	});
	hotReload(second);
	second.listen(0, "127.0.0.1");
	await once(second, "listening");
	const secondAddress = second.address();
	assert(secondAddress && typeof secondAddress !== "string");
	const other = `http://127.0.0.1:${secondAddress.port}/`;
	const server = createServer(async (req, res) => {
		hits.push(req.url!);
		assert.equal(req.headers["proxy-authorization"], undefined);
		if (req.url === "/challenge") return res.writeHead(407, { "Proxy-Authenticate": "Basic" }).end();
		if (req.url === "/redirect") return res.writeHead(302, { location: other }).end();
		if (req.url === "/post?q=1") {
			let data = "";
			for await (const chunk of req) data += chunk;
			return res.end(data);
		}
		res.writeHead(200, { "content-type": "text/html" }).end("<title>SSH fixture</title>");
	});
	cleanup.defer(() => {
		server.close();
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert(address && typeof address !== "string");
	const origin = new URL(`http://localhost:${address.port}`);
	return { cleanup, home, host: { connection, home }, origin, hits, secondary, other };
}

function credentials(proxy: { username: string; password: string }) {
	return `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString("base64")}`;
}

test("remote proxy requires authentication and forwards multi-origin HTTP without passing proxy credentials", async (t) => {
	const { cleanup, host, origin, hits, other, secondary } = await fixture(t);
	const { proxy, close } = await remoteProxy(
		async () => host,
		"follow",
		() => assert.fail("helper lost"),
	);
	cleanup.defer(close);
	async function post(path: string, auth = credentials(proxy), authority = new URL(path).host) {
		const req = request(proxy.server, {
			method: "POST",
			path,
			headers: { Host: authority, "Proxy-Authorization": auth },
		});
		req.end("payload");
		const [reply] = await once(req, "response");
		let text = "";
		for await (const chunk of reply) text += chunk;
		return { status: reply.statusCode, text };
	}
	assert.equal((await post(origin.href, "wrong")).status, 407);
	assert.equal((await post(origin.href, credentials(proxy), new URL(other).host)).status, 403);
	for (const path of ["ftp://localhost/", "https://localhost/", "http://user@localhost/", "http://localhost:0/"]) {
		assert.equal((await post(path)).status, 403);
	}
	assert.deepEqual(hits, []);
	assert.deepEqual(await post(`${origin.href}post?q=1`), { status: 200, text: "payload" });
	assert.equal((await post(`${origin.href}redirect`)).status, 302);
	assert.equal((await post(`${origin.href}challenge`)).status, 403);
	assert.equal((await post(other)).status, 200);
	assert.deepEqual(secondary, ["/"]);
	assert.deepEqual(hits, ["/post?q=1", "/redirect", "/challenge"]);
});

test("CONNECT requires proxy authentication and a valid host and port", async (t) => {
	const { cleanup, host, origin, hits } = await fixture(t);
	origin.protocol = "https:";
	const { proxy, close } = await remoteProxy(
		async () => host,
		"follow",
		() => assert.fail("helper lost"),
	);
	cleanup.defer(close);
	async function tunnel(authority: string, auth = credentials(proxy)) {
		const socket = connect(Number(new URL(proxy.server).port), "127.0.0.1");
		socket.write(
			`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Authorization: ${auth}\r\n\r\nGET /tunnel HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\n\r\n`,
		);
		let data = "";
		for await (const chunk of socket) data += chunk;
		return data;
	}
	assert.match(await tunnel(origin.host, "wrong"), /^HTTP\/1.1 407/);
	for (const bad of ["localhost", "localhost:0", "localhost:65536", "user@localhost:80", "localhost:80/path"]) {
		assert.match(await tunnel(bad), /^HTTP\/1.1 403/);
	}
	assert.deepEqual(hits, []);
	assert.match(await tunnel(origin.host), /SSH fixture/);
	assert.deepEqual(hits, ["/tunnel"]);
});

test("an existing CONNECT tunnel stops forwarding when the owner loses access", async (t) => {
	const { cleanup, host, origin, hits } = await fixture(t);
	origin.protocol = "https:";
	let permitted = true;
	const lost = t.mock.fn();
	const { proxy, close } = await remoteProxy(
		async () => {
			if (!permitted) throw new Error("Access revoked");
			return host;
		},
		"follow",
		lost,
	);
	cleanup.defer(close);
	const socket = connect(Number(new URL(proxy.server).port), "127.0.0.1");
	cleanup.defer(() => {
		socket.destroy();
	});
	socket.write(
		`CONNECT ${origin.host} HTTP/1.1\r\nHost: ${origin.host}\r\nProxy-Authorization: ${credentials(proxy)}\r\n\r\nGET /first HTTP/1.1\r\nHost: ${origin.host}\r\n\r\n`,
	);
	let data = "";
	while (!data.includes("SSH fixture")) data += (await once(socket, "data"))[0];
	permitted = false;
	const ended = once(socket, "close");
	socket.write(`GET /second HTTP/1.1\r\nHost: ${origin.host}\r\nConnection: close\r\n\r\n`);
	await ended;
	assert.deepEqual(hits, ["/first"]);
	assert.equal(lost.mock.callCount(), 1);
});

test("an idle Local tunnel closes when SSH access is revoked, even without pane requests", async (t) => {
	const { cleanup, host, origin } = await fixture(t);
	let permitted = true;
	const lost = t.mock.fn();
	const { proxy, close } = await remoteProxy(
		async () => {
			if (!permitted) throw new Error("Access revoked");
			return host;
		},
		"local",
		lost,
	);
	cleanup.defer(close);
	const socket = connect(Number(new URL(proxy.server).port), "127.0.0.1");
	cleanup.defer(() => {
		socket.destroy();
	});
	socket.write(
		`CONNECT ${origin.host} HTTP/1.1\r\nHost: ${origin.host}\r\nProxy-Authorization: ${credentials(proxy)}\r\n\r\n`,
	);
	assert.match(String((await once(socket, "data"))[0]), /200 Connection Established/);
	const ended = once(socket, "close", { signal: AbortSignal.timeout(15000) });
	permitted = false;
	await ended;
	assert.equal(lost.mock.callCount(), 1);
});

const scope: Scope = {
	project: "project",
	conversation: "one",
	machine: "ssh" as ThingId,
	folder: "/fixture",
	agent: false,
};

test("only owner opt-in opens SSH; a disposable, proxied browser shares the project pause but not its data", async (t) => {
	const { cleanup, home, host, origin, hits, secondary, other } = await fixture(t);
	const engine = new BrowserEngine(join(home, "profiles"), chromium);
	cleanup.defer(() => engine.close());
	const launch = t.mock.method(chromium, "launchPersistentContext");
	const reach = t.mock.fn(async () => host);
	const local = { ...scope, machine: undefined, conversation: "local", agent: true };
	let grant: string | undefined = scope.machine;
	const owner = (command: Command) => engine.run(scope, command, reach, grant);
	const agent = (command: Command) => engine.run({ ...scope, agent: true }, command, reach);
	const approve = { action: "connect", machine: scope.machine!, network: "follow" } as const;
	const state = async () => (await engine.run(scope, { action: "state" }, reach)).state!;
	assert.equal((await engine.run(scope, { action: "state" }, reach)).remote?.machine, scope.machine);
	await assert.rejects(agent(approve), /owner/);
	await assert.rejects(agent({ action: "tabs" }), /owner/);
	await assert.rejects(owner({ ...approve, machine: "other" }), /changed/);
	await assert.rejects(engine.run(scope, approve, reach, "stale"), /changed/);
	await assert.rejects(
		owner({ action: "connect", machine: scope.machine!, origin: origin.origin } as unknown as Command),
		/changed/,
	);
	assert.equal(reach.mock.callCount(), 0);
	assert.equal(launch.mock.callCount(), 0);
	await owner(approve);
	const first = await state();
	grant = first.remote!.id;
	assert.equal(first.remote!.network, "follow");
	assert.equal(first.tabs[0].url, "about:blank");
	assert.equal(hits.length, 0);
	await assert.rejects(owner({ ...approve, network: "local" }), /changed/);
	await assert.rejects(engine.run({ ...scope, conversation: "different" }, { action: "tabs" }, reach, grant), /owner/);
	await owner({ action: "navigate", url: origin.href });
	await assert.rejects(engine.run(scope, { action: "state" }, reach, "stale"), /changed/);
	assert.equal(
		((await owner({ action: "tabs" })).result as { tabs: { title: string }[] }).tabs[0].title,
		"SSH fixture",
	);
	assert.equal(first.control, "human");
	assert.equal(launch.mock.calls[0].arguments[0], "");
	const options = launch.mock.calls[0].arguments[1]!;
	assert.equal(options.chromiumSandbox, true);
	assert.equal(options.acceptDownloads, false);
	assert.equal(options.serviceWorkers, "block");
	assert.equal(options.proxy?.bypass, "<-loopback>");
	assert.ok(options.proxy?.password);
	await assert.rejects(engine.run(local, { action: "tabs" }), /human control/);
	await assert.rejects(engine.run(scope, { action: "resume" }, reach), /changed/);
	await owner({ action: "resume" });
	assert.equal((await agent({ action: "evaluate", script: `fetch("${other}").then(r=>r.ok)` })).result, true);
	assert.equal((await agent({ action: "evaluate", script: "fetch('/redirect').then(r=>r.status)" })).result, 200);
	assert.deepEqual(secondary, ["/", "/"]);
	assert.equal(
		(await agent({ action: "evaluate", script: subscribe(`${other.replace("http:", "ws:")}reload`) })).result,
		"OK",
	);
	await agent({ action: "evaluate", script: "localStorage.test='remote'" });
	await engine.run(local, { action: "navigate", url: origin.href });
	assert.equal((await engine.run(local, { action: "evaluate", script: "localStorage.test ?? null" })).result, null);
	await engine.run({ ...local, agent: false }, { action: "takeover" });
	await assert.rejects(agent({ action: "tabs" }), /human control/);
	await owner({ action: "resume" });
	for (const url of ["http://user@localhost/", "file:///dev/null", "ftp://localhost/", `blob:${origin.href}`]) {
		await assert.rejects(agent({ action: "navigate", url }), /HTTP/);
	}
	const before = hits.length;
	for (const command of [agent, owner])
		await assert.rejects(
			command({ action: "navigate", url: `http://alice:s3cret@localhost:${origin.port}/signin` }),
			(error: Error) => /without credentials/.test(error.message) && !/alice|s3cret/.test(error.message),
		);
	assert.equal(hits.length, before);
	assert.doesNotMatch(JSON.stringify((await engine.run(scope, { action: "state" }, reach)).state!.tabs), /s3cret/);
	await assert.rejects(agent({ action: "upload", selector: "input", path: "demo" }), /unavailable/);
	await assert.rejects(agent({ action: "download", selector: "a", path: "demo" }), /unavailable/);
	await assert.rejects(owner({ action: "saveImage", x: 1, y: 1, path: "image.png" }), /unavailable/);
	await assert.rejects(owner({ action: "desktop", origin: origin.origin }), /unavailable/);
	await assert.rejects(owner({ action: "share", mode: "authenticated", confirmSignIns: true }), /unavailable/);
	await assert.rejects(agent({ action: "disconnect" }), /owner/);
	assert.ok(hits.includes("/"));
	await owner({ action: "takeover" });
	await owner({ action: "disconnect" });
	const disconnected = await engine.run(scope, { action: "state" }, reach);
	assert.equal(disconnected.remote?.machine, scope.machine);
	assert.equal(disconnected.remote?.paused, true);
	await engine.run(scope, { action: "resume" }, reach, scope.machine);
	assert.equal((await engine.run(scope, { action: "state" }, reach)).remote?.paused, false);
	await assert.rejects(agent({ action: "tabs" }), /owner/);
});

test("Chromium checks HTTPS certificates and tunnels HTTPS and secure hot reload through pi-env", async (t) => {
	const { cleanup, home, host } = await fixture(t);
	const keyPath = join(home, "key.pem");
	const cert = execFileSync(
		"openssl",
		["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-days", "1", "-subj", "/CN=localhost"],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	const secure = createSecureServer({ key: await readFile(keyPath), cert }, (req, res) => {
		assert.equal(req.headers["proxy-authorization"], undefined);
		res.end("SSH secure");
	});
	hotReload(secure);
	cleanup.defer(() => {
		secure.close();
	});
	secure.listen(0, "127.0.0.1");
	await once(secure, "listening");
	const address = secure.address();
	assert(address && typeof address !== "string");
	const authority = `localhost:${address.port}`;
	const url = `https://${authority}/`;
	const reach = async () => host;
	const engine = new BrowserEngine(join(home, "profiles"), chromium);
	cleanup.defer(() => engine.close());
	await engine.run(scope, { action: "connect", machine: scope.machine!, network: "follow" }, reach, scope.machine);
	const grant = (await engine.run(scope, { action: "state" }, reach)).state!.remote!.id;
	await assert.rejects(engine.run(scope, { action: "navigate", url }, reach, grant), /ERR_CERT_/);
	await engine.run(scope, { action: "disconnect" }, reach, grant);

	// Trust only the synthetic server's ephemeral key in a separate test browser.
	const spki = new X509Certificate(cert).publicKey.export({ format: "der", type: "spki" });
	const fingerprint = createHash("sha256").update(spki).digest("base64");
	const { proxy, close } = await remoteProxy(reach, "follow", () => assert.fail("helper lost"));
	cleanup.defer(close);
	const calls = t.mock.method(host.connection, "request");
	const context = await chromium.launchPersistentContext("", {
		channel: "chromium",
		chromiumSandbox: true,
		proxy,
		args: [`--ignore-certificate-errors-spki-list=${fingerprint}`],
	});
	cleanup.defer(() => context.close());
	const page = context.pages()[0];
	assert.equal(await (await page.goto(url))?.text(), "SSH secure");
	assert.equal(await page.evaluate(subscribe(`wss://${authority}/reload`)), "OK");
	const helpers = calls.mock.calls.filter(({ arguments: [op] }) => op === "process");
	assert.ok(helpers.length >= 2);
	for (const call of helpers) {
		const { argv } = call.arguments[1] as { argv: string[] };
		assert.deepEqual(argv.slice(-2), ["localhost", String(address.port)]);
	}
});

test("Local uses the Pi server without a remote helper or project sign-ins and still expires with SSH", async (t) => {
	const { cleanup, home, host, origin, hits, other } = await fixture(t);
	const engine = new BrowserEngine(join(home, "profiles"), chromium);
	cleanup.defer(() => engine.close());
	const project = { ...scope, machine: undefined, conversation: "local" };
	await engine.run(project, { action: "navigate", url: origin.href });
	await engine.run(project, { action: "evaluate", script: "localStorage.test='signed in'" });
	const calls = t.mock.method(host.connection, "request");
	const reach = async () => host;
	const approve = { action: "connect", machine: scope.machine!, network: "local" } as const;
	await assert.rejects(engine.run({ ...scope, agent: true }, approve, reach), /owner/);
	await engine.run(scope, approve, reach, scope.machine);
	const state = async () => engine.run(scope, { action: "state" }, reach);
	const first = (await state()).state!;
	assert.equal(first.control, "human");
	assert.equal(first.remote!.network, "local");
	const owner = (command: Command) => engine.run(scope, command, reach, first.remote!.id);
	await owner({ action: "navigate", url: origin.href });
	assert.equal((await owner({ action: "evaluate", script: "localStorage.test ?? null" })).result, null);
	assert.equal(
		(await owner({ action: "evaluate", script: subscribe(`${other.replace("http:", "ws:")}reload`) })).result,
		"OK",
	);
	await assert.rejects(owner({ action: "desktop", origin: origin.origin }), /unavailable/);
	await assert.rejects(owner({ action: "upload", selector: "input", path: "demo" }), /unavailable/);
	await assert.rejects(
		owner({ action: "openPopup", tab: first.active, url: origin.href, confirmAction: "test" }),
		/private local/,
	);
	await assert.rejects(owner({ action: "share", mode: "isolated" }), /unavailable/);
	assert.equal(calls.mock.callCount(), 0);
	await host.connection.close();
	await assert.rejects(owner({ action: "navigate", url: `${origin.href}stale` }), /changed/);
	assert.ok((await state()).remote);
	assert.ok(!hits.includes("/stale"));
});

for (const failure of ["transport", "helper"]) {
	test(`SSH never falls back to local loopback when the ${failure} fails`, async (t) => {
		const { cleanup, home, host, origin, hits } = await fixture(t);
		const engine = new BrowserEngine(join(home, "profiles"), chromium);
		cleanup.defer(() => engine.close());
		const reach = async () => host;
		await engine.run(scope, { action: "connect", machine: scope.machine!, network: "follow" }, reach, scope.machine);
		const grant = (await engine.run(scope, { action: "state" }, reach)).state!.remote!.id;
		if (failure === "transport") await host.connection.close();
		const dispatch =
			failure === "helper"
				? t.mock.method(host.connection, "request", async () => {
						throw new Error("Remote process unavailable");
					})
				: undefined;
		await assert.rejects(engine.run(scope, { action: "navigate", url: `${origin.href}probe` }, reach, grant));
		if (dispatch) assert.equal(dispatch.mock.calls[0].arguments[0], "process");
		assert(!hits.includes("/probe"));
		assert.ok((await engine.run(scope, { action: "state" }, reach)).remote);
	});
}

test("SSH approvals end on location or connection changes; stale pane input cannot launch local Chromium", async (t) => {
	const { cleanup, home, host } = await fixture(t);
	const engine = new BrowserEngine(join(home, "profiles"), chromium);
	cleanup.defer(() => engine.close());
	const launch = t.mock.method(chromium, "launchPersistentContext");
	const reach = async () => host;
	const approve = { action: "connect", machine: scope.machine!, network: "follow" } as const;
	await engine.run(scope, approve, reach, scope.machine);
	const grant = (await engine.run(scope, { action: "state" }, reach)).state!.remote!.id;
	const local = { ...scope, machine: undefined };
	await assert.rejects(engine.run(local, { action: "state" }), /changed/);
	await assert.rejects(engine.run(local, { action: "type", text: "stale" }, undefined, grant), /changed/);
	assert.equal(launch.mock.callCount(), 1);
	assert.ok((await engine.run(scope, { action: "state" }, reach)).remote);
	await engine.run(scope, approve, reach, scope.machine);
	const replacement = await fixture(t);
	await assert.rejects(
		engine.run(scope, { action: "state" }, async () => replacement.host),
		/changed/,
	);
	assert.ok((await engine.run(scope, { action: "state" }, reach)).remote);
});

function probe(server: string, auth: string, origin: URL) {
	const req = request(server, { path: origin.href, headers: { Host: origin.host, "Proxy-Authorization": auth } });
	req.end();
	return once(req, "response");
}

test("a background request after access is revoked cannot start a helper", async (t) => {
	const { cleanup, host, origin, hits } = await fixture(t);
	let allowed = true;
	const lost = t.mock.fn();
	const { proxy, close } = await remoteProxy(
		async () => {
			if (!allowed) throw new Error("Access revoked");
			return host;
		},
		"follow",
		lost,
	);
	cleanup.defer(close);
	const requests = t.mock.method(host.connection, "request");
	allowed = false;
	await assert.rejects(probe(proxy.server, credentials(proxy), origin));
	assert.equal(lost.mock.callCount(), 1);
	assert.equal(requests.mock.callCount(), 0);
	assert.deepEqual(hits, []);
});

test("restarting the daemon on the same connection cannot carry over SSH approval", async (t) => {
	const { cleanup, home, origin, hits } = await fixture(t);
	const daemon = piEnvDaemons().local!;
	let interrupt: () => void;
	const connection = new Connection({
		transport: async (token, events) => {
			const child = spawn(daemon, ["serve", "--token", token], { cwd: home });
			const exited = once(child, "exit");
			child.stdout.on("data", events.data);
			child.stderr.resume();
			interrupt = () => events.end("fixture lost transport");
			return {
				write(bytes) {
					child.stdin.write(bytes);
				},
				async close() {
					child.stdin.end();
					await exited;
				},
			};
		},
	});
	cleanup.defer(() => connection.close());
	const lost = t.mock.fn();
	const { proxy, close } = await remoteProxy(async () => ({ connection, home }), "follow", lost);
	cleanup.defer(close);
	const before = await connection.session();
	interrupt!();
	assert.notEqual(await connection.session(), before);
	await assert.rejects(probe(proxy.server, credentials(proxy), origin));
	assert.equal(lost.mock.callCount(), 1);
	assert.deepEqual(hits, []);
});
