import type { Page } from "playwright";

function decode(value: string) {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/**
 * Loads `url`. A name and password in it answer its own origin's challenge and appear nowhere else.
 * An Authorization header would follow redirects to other hosts. Chromium sends an answer only to the
 * origin that asked and remembers it until the browser closes, so one navigation is enough.
 */
export async function visit(page: Page, url: URL, options: Parameters<Page["goto"]>[1]) {
	if (!url.username && !url.password) return page.goto(url.href, options);
	const credentials = { username: decode(url.username), password: decode(url.password) };
	const address = new URL(url);
	address.username = "";
	address.password = "";
	const session = await page.context().newCDPSession(page);
	let answered = false;
	session.on("Fetch.requestPaused", ({ requestId }) => {
		void session.send("Fetch.continueRequest", { requestId }).catch(() => {});
	});
	session.on("Fetch.authRequired", ({ requestId, authChallenge: { source, origin } }) => {
		// A second challenge means that the site refused them.
		const answer = !answered && source !== "Proxy" && origin === address.origin;
		answered ||= answer;
		void session
			.send("Fetch.continueWithAuth", {
				requestId,
				authChallengeResponse: answer
					? { response: "ProvideCredentials", ...credentials }
					: { response: "Default" },
			})
			.catch(() => {});
	});
	try {
		await session.send("Fetch.enable", {
			handleAuthRequests: true,
			patterns: [{ urlPattern: "*", resourceType: "Document" }],
		});
		return await page.goto(address.href, options);
	} finally {
		await session.detach().catch(() => {});
	}
}
