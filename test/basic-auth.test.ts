import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { chromium } from "playwright";
import { BrowserEngine } from "../engine.ts";
import type { Command } from "../protocol.ts";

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
	const run = async (command: Command) =>
		(await engine.run({ folder: root, conversation: "main", project: "project", agent: true }, command)).result;
	const login = (path: string) => `http://alice%40home:p%3Aw%25@${gated}${path}`;
	const text = () => run({ action: "evaluate", script: "document.body.innerText" });
	return { run, login, text, gated, other, received };
}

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
