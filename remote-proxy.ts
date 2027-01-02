import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, request } from "node:http";
import { connect, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { type Connection, openProcess } from "@earendil-works/pi-roam/v1/server";
import type { Network } from "./protocol.ts";

export type RemoteHost = { connection: Connection; home: string };
type Reach = () => Promise<RemoteHost>;

// Pass the hostname, not a locally resolved address. No shell, remote listener or file installation.
const helper = `
const socket = require('node:net').connect(Number(process.argv[2]), process.argv[1]);
socket.on('error', () => { process.exitCode = 1; });
socket.on('close', () => process.stdin.destroy());
process.stdin.pipe(socket).pipe(process.stdout);
`;

function tunnel(remote: RemoteHost | undefined, url: URL, authorize: () => Promise<void>, lost: () => void) {
	const host = url.hostname.replace(/^\[|\]$/g, "");
	const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
	function receive(bytes: Uint8Array) {
		// pi-env's stdout callback has no pause. Never buffer an unlimited response behind a slow client.
		if (pipe.readableLength > 4 * 1024 * 1024) pipe.destroy(new Error("Browser response buffer full"));
		else if (!pipe.destroyed) pipe.push(bytes);
	}
	async function open() {
		if (remote) {
			const child = await openProcess(remote.connection, {
				cwd: remote.home,
				argv: ["node", "-e", helper, "--", host, String(port)],
				onStdout: receive,
			});
			void child.exited.then(
				(code) => {
					if (code === 0) pipe.push(null);
					else pipe.destroy(new Error("Remote connection failed"));
				},
				() => {
					// Closing the client deliberately kills the process, which rejects exited too.
					if (!pipe.destroyed) unavailable();
				},
			);
			return child;
		}
		// Local is also an SSH grant. Use the same authenticated proxy and revocation path.
		await authorize();
		const socket = connect({ host, port });
		socket.on("data", receive);
		socket.on("end", () => pipe.push(null));
		socket.on("error", (error) => pipe.destroy(error));
		return {
			write: (chunk: Buffer) => socket.write(chunk),
			closeStdin: () => socket.end(),
			close: () => socket.destroy(),
		};
	}
	function unavailable() {
		pipe.destroy(new Error("Browser network unavailable"));
		lost();
	}
	const pipe = new Duplex({
		read() {},
		write(chunk, _encoding, done) {
			// A single CONNECT can carry many requests, including WebSocket traffic.
			void program
				.then(async (child) => {
					await authorize();
					if (!pipe.destroyed) child.write(chunk);
				})
				.then(
					() => done(),
					(error) => {
						done(error);
						lost();
					},
				);
		},
		final(done) {
			program.then((child) => {
				child.closeStdin();
				done();
			}, done);
		},
		destroy(error, done) {
			void program.then(
				(child) => child.close(),
				() => {},
			);
			done(error);
		},
	});
	const program = open();
	void program.catch(unavailable);
	return pipe;
}

function headers(input: IncomingHttpHeaders) {
	const output = { ...input };
	for (const name of [
		"connection",
		"keep-alive",
		"proxy-authorization",
		"proxy-authenticate",
		"proxy-connection",
		"te",
		"trailer",
		"transfer-encoding",
		"upgrade",
		...(input.connection?.split(",") ?? []),
	]) {
		delete output[name.trim().toLowerCase()];
	}
	return output;
}

export async function remoteProxy(reach: Reach, network: Network, lost: () => void) {
	const host = await reach();
	const { connection } = host;
	const [session, info] = await Promise.all([connection.session(), connection.info()]);
	let closed = false;
	// openProcess calls info() then request() without a session. Either can normally reconnect.
	// Use the approved hello and pin the actual dispatch, not just a preflight check.
	async function check(resolve: Reach) {
		const current = await resolve();
		if (
			current.connection !== connection ||
			current.home !== host.home ||
			(await connection.session()) !== session ||
			closed
		)
			throw new Error("Remote authorization expired");
	}
	const authorize = () => check(reach);
	const dispatch: Connection["request"] = async (op, json, options) => {
		if (op === "process") await authorize();
		return connection.request(op, json, { ...options, session });
	};
	const pinned = new Proxy(connection, {
		get(_target, key) {
			if (key === "info") return async () => info;
			if (key === "request") return dispatch;
			throw new Error("Unsupported remote operation");
		},
	});
	const remote = network === "local" ? undefined : { connection: pinned, home: host.home };
	const username = "browser";
	const password = randomBytes(32).toString("hex");
	const expected = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
	const challenge = { "Proxy-Authenticate": 'Basic realm="Browser"' };
	function revoke() {
		if (closed) return;
		close();
		lost();
	}
	function authorized(req: IncomingMessage) {
		return req.headers["proxy-authorization"] === expected;
	}
	const server = createServer((req, res) => {
		if (!authorized(req)) return res.writeHead(407, challenge).end();
		const url = URL.parse(req.url ?? "");
		if (
			!url ||
			url.protocol !== "http:" ||
			url.username ||
			url.password ||
			url.port === "0" ||
			req.headers.host !== url.host ||
			req.headers.upgrade
		)
			return res.writeHead(403).end();
		const upstream = request(
			{
				method: req.method,
				path: url.pathname + url.search,
				headers: { ...headers(req.headers), host: url.host, connection: "close" },
				createConnection: () => tunnel(remote, url, authorize, revoke),
			},
			(reply) => {
				if (reply.statusCode === 407) {
					reply.destroy();
					res.writeHead(403).end();
					return;
				}
				res.writeHead(reply.statusCode ?? 502, headers(reply.headers));
				reply.on("error", () => res.destroy()).pipe(res);
			},
		);
		upstream.on("error", () => res.destroy());
		res.on("close", () => upstream.destroy());
		req.pipe(upstream);
	});
	server.on("connect", (req, socket, head) => {
		if (!authorized(req))
			return socket.end(
				'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Browser"\r\nConnection: close\r\n\r\n',
			);
		// Chromium uses CONNECT for HTTPS and both kinds of WebSocket.
		const url = URL.parse(`https://${req.url}`);
		if (!url || url.port === "0" || req.url !== `${url.hostname}:${url.port || 443}` || req.headers.host !== req.url)
			return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
		req.socket.setTimeout(0);
		const pipe = tunnel(remote, url, authorize, revoke);
		socket.on("close", () => pipe.destroy());
		pipe.on("error", () => socket.destroy());
		socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
		if (head.length) pipe.write(head);
		socket.pipe(pipe).pipe(socket);
	});
	const sockets = new Set<Socket>();
	server.maxConnections = 32;
	server.setTimeout(30_000);
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.on("error", () => socket.destroy());
		socket.on("close", () => sockets.delete(socket));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Remote proxy failed to bind");
	// Even a receive-only connection in a hidden pane must expire when access is revoked.
	async function verify() {
		try {
			await authorize();
			if (!closed) timer = setTimeout(verify, 5000).unref();
		} catch {
			revoke();
		}
	}
	let timer = setTimeout(verify, 5000).unref();
	function close() {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		server.close();
		for (const socket of sockets) socket.destroy();
	}
	return {
		check,
		proxy: { server: `http://127.0.0.1:${address.port}`, username, password, bypass: "<-loopback>" },
		close,
	};
}
