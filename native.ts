import type { Frame, Page } from "playwright";
import type { ContextMenu, Point } from "./protocol.ts";

// Chromium draws its context menu outside the page, so it never reaches the streamed frames.
// Describe the target as plain data; the pane draws its own menu.

/** The element at a viewport point, looking through shadow roots and (cross-origin) iframes. */
async function elementAt(page: Page, { x, y }: Point) {
	let frame: Frame = page.mainFrame();
	const at = { x, y };
	while (true) {
		const handle = await frame.evaluateHandle(({ x, y }) => {
			let element = document.elementFromPoint(x, y);
			while (element?.shadowRoot) {
				const inner = element.shadowRoot.elementFromPoint(x, y);
				if (!inner || inner === element) break;
				element = inner;
			}
			return element;
		}, at);
		const element = handle.asElement();
		if (!element) return;
		const child = await element.contentFrame();
		if (!child) return { frame, element };
		const offset = await element.evaluate((node) => {
			const box = node.getBoundingClientRect();
			return { x: box.left + node.clientLeft, y: box.top + node.clientTop };
		});
		at.x -= offset.x;
		at.y -= offset.y;
		frame = child;
	}
}

/** Right-click, then describe the target unless the page handled the event with its own menu. */
export async function contextMenu(page: Page, point: Point): Promise<ContextMenu | undefined> {
	const hit = await elementAt(page, point);
	const listener = await hit?.frame.evaluateHandle(() => ({
		result: new Promise<ContextMenu | undefined>((resolve) => {
			setTimeout(resolve, 1000);
			function opened(event: MouseEvent) {
				const path = event.composedPath();
				// Let every page handler run before asking whether one of them took the event.
				setTimeout(() => {
					if (event.defaultPrevented) return resolve(undefined);
					const elements = path.filter((node): node is Element => node instanceof Element);
					const field = elements[0];
					const input = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement;
					const secret = field instanceof HTMLInputElement && field.type === "password";
					const link = elements.find((node) => node instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined;
					const image = field instanceof HTMLImageElement ? field.currentSrc : "";
					const web = (url?: string) => (url && /^https?:/i.test(url) ? url : undefined);
					resolve({
						text: secret
							? ""
							: input
								? field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
								: String(getSelection() ?? ""),
						link: web(link?.href),
						image: web(image),
						editable:
							(input && !field.readOnly && !field.disabled) ||
							(field instanceof HTMLElement && field.isContentEditable),
					});
				});
			}
			window.addEventListener("contextmenu", opened, { once: true, capture: true });
		}),
	}));
	await page.mouse.click(point.x, point.y, { button: "right" });
	// The click may have navigated the frame away.
	return listener?.evaluate(({ result }) => result).catch(() => undefined);
}

/** Send the real shortcut, so page handlers and editors work, and return the text it copied. */
export async function copy(page: Page, kind: "copy" | "cut") {
	let frame: Frame = page.mainFrame();
	while (true) {
		const handle = await frame.evaluateHandle(() => document.activeElement);
		const child = await handle.asElement()?.contentFrame();
		if (!child) break;
		frame = child;
	}
	const listener = await frame.evaluateHandle((kind) => {
		const state = { text: "" };
		// Password fields never fire copy, so they can't leak or clobber the clipboard.
		window.addEventListener(
			kind,
			(event) => {
				const field = event.composedPath()[0];
				if (event.defaultPrevented) state.text = event.clipboardData?.getData("text/plain") ?? "";
				else if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
					state.text = field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0);
				else state.text = String(getSelection() ?? "");
			},
			{ once: true },
		);
		return state;
	}, kind);
	await page.keyboard.press(kind === "copy" ? "Control+c" : "Control+x");
	return listener.evaluate(({ text }) => text);
}
