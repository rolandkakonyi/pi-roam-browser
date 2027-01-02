import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { chromium } from "playwright";
import { BrowserEngine } from "../engine.ts";
import type { Command, Scope } from "../protocol.ts";

async function serve(t: TestContext, listener: RequestListener) {
	const server = createServer(listener);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), "pi-roam-browser-"));
	const engine = new BrowserEngine(root, chromium);
	t.after(async () => {
		await engine.close();
		await rm(root, { recursive: true, force: true });
	});
	const received: (string | undefined)[] = [];
	const other = await serve(t, (req, res) => {
		received.push(req.headers.authorization);
		res.writeHead(200, { "content-type": "text/html" }).end("Other host");
	});
	const expected = `Basic ${Buffer.from("alice@home:p:w%").toString("base64")}`;
	const gated = await serve(t, (req, res) => {
		if (req.headers.authorization !== expected)
			res.writeHead(401, { "www-authenticate": 'Basic realm="test"' }).end("Denied");
		else if (req.url === "/away") res.writeHead(302, { location: `http://${other}/landed` }).end();
		else if (req.url === "/script.js") res.end("document.title = 'script ran'");
		else res.writeHead(200, { "content-type": "text/html" }).end("Secret<script src=/script.js></script>");
	});
	const scope = { folder: root, conversation: "main", project: "project", agent: true };
	const run = async (command: Command, override?: Partial<Scope>) =>
		(await engine.run({ ...scope, ...override }, command)).result;
	const login = (path: string) => `http://alice%40home:p%3Aw%25@${gated}${path}`;
	const text = () => run({ action: "evaluate", script: "document.body.innerText" });
	return { run, login, text, gated, other, received, engine, scope };
}

const secret = /alice|p%3Aw|p:w/;

test("URL credentials answer the challenge, stay out of the URL and last for the origin", async (t) => {
	const { run, login, text, gated } = await fixture(t);
	assert.equal(await run({ action: "new", url: login("/") }), `http://${gated}/`);
	assert.equal(await text(), "Secret");
	assert.equal(await run({ action: "evaluate", script: "document.title" }), "script ran");
	await run({ action: "navigate", url: `http://${gated}/later` });
	assert.equal(await text(), "Secret");
	await run({ action: "new", url: `http://${gated}/second-tab` });
	assert.equal(await text(), "Secret");
});

test("credentials are not sent to a host the origin redirects to", async (t) => {
	const { run, login, text, other, received } = await fixture(t);
	assert.equal(await run({ action: "new", url: login("/away") }), `http://${other}/landed`);
	assert.equal(await text(), "Other host");
	assert(received.length > 0);
	assert(received.every((header) => header === undefined));
});

test("missing or wrong credentials fail instead of retrying forever", async (t) => {
	const { run, gated } = await fixture(t);
	await assert.rejects(run({ action: "new", url: `http://${gated}/` }), /ERR_INVALID_AUTH_CREDENTIALS/);
	await assert.rejects(run({ action: "navigate", url: `http://a:b@${gated}/` }), /ERR_INVALID_AUTH_CREDENTIALS/);
});

test("credentials do not answer another host's challenge after a redirect", async (t) => {
	const { run, gated } = await fixture(t);
	const attempts: (string | undefined)[] = [];
	const asking = await serve(t, (req, res) => {
		attempts.push(req.headers.authorization);
		res.writeHead(401, { "www-authenticate": 'Basic realm="test"' }).end("Denied");
	});
	const start = await serve(t, (_req, res) => {
		res.writeHead(302, { location: `http://${asking}/` }).end();
	});
	await assert.rejects(run({ action: "new", url: `http://alice%40home:p%3Aw%25@${start}/` }));
	// The first host never asked, so nothing may be kept for a later visit either.
	await assert.rejects(run({ action: "navigate", url: `http://${gated}/` }), /ERR_INVALID_AUTH_CREDENTIALS/);
	assert(attempts.length > 0);
	assert(attempts.every((header) => header === undefined));
});

test("credentials stay out of state, diagnostics, annotations, history and errors", async (t) => {
	const { run, login, engine, scope } = await fixture(t);
	await run({ action: "new", url: login("/") });
	const human = { ...scope, agent: false };
	const seen = [
		await run({ action: "tabs" }),
		(await engine.run(human, { action: "state" })).state!.tabs,
		await run({ action: "diagnostics", panel: "network" }),
		await run({ action: "diagnostics", panel: "errors" }),
		await run({ action: "diagnostics", panel: "console" }),
		await run({ action: "evaluate", script: "[location.href, document.URL, document.referrer]" }),
		(await engine.run(human, { action: "annotate", x: 5, y: 5 })).annotation!.url,
	];
	assert.doesNotMatch(JSON.stringify(seen), secret);
	await engine.run(human, { action: "resume" });
	const closed = await serve(t, (req) => void req.socket.destroy());
	for (const url of [
		`http://alice%40home:p%3Aw%25@${closed}/`,
		"ftp://alice%40home:p%3Aw%25@localhost/",
		"http://alice%40home:p%3Aw%25@local host/",
	])
		await assert.rejects(run({ action: "navigate", url }), (error: Error) => {
			assert.doesNotMatch(`${error.message}${error.stack}`, secret);
			return true;
		});
});

test("an isolated shared browser does not inherit the owner's HTTP sign-in", async (t) => {
	const { run, login, gated, engine, scope } = await fixture(t);
	await run({ action: "new", url: login("/") });
	const session = "session" as Scope["session"] & string;
	const owner = { ...scope, agent: false, session };
	await engine.run(owner, { action: "share", mode: "isolated" });
	const guest = { ...owner, grant: engine.grantFor(session), participant: true, person: "guest" };
	await assert.rejects(engine.run(guest, { action: "new", url: `http://${gated}/` }), /ERR_INVALID_AUTH_CREDENTIALS/);
});
