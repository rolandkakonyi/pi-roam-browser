import styles from "./pane.module.css";
import type { Command, ContextMenu, Point, Viewport } from "./protocol.ts";

type MenuProps = {
	menu: ContextMenu;
	at: Point;
	viewport: Viewport;
	act: (command: Command) => void;
	write: (text: string) => void;
	copy: (cut: boolean) => void;
	paste: () => void;
	close: () => void;
};

/** Stands in for Chromium's menu. `menu` is untrusted page data: render it as text only. */
export function ContextMenuView({
	menu: { text, link, image, editable },
	at,
	viewport,
	act,
	write,
	copy,
	paste,
	close,
}: MenuProps) {
	const x = (100 * at.x) / viewport.width;
	const y = (100 * at.y) / viewport.height;
	const place = {
		...(x > 50 ? { right: `${100 - x}%` } : { left: `${x}%` }),
		...(y > 50 ? { bottom: `${100 - y}%`, maxHeight: `${y}%` } : { top: `${y}%`, maxHeight: `${100 - y}%` }),
	};
	function item(label: string, run: () => void) {
		return (
			<button
				type="button"
				role="menuitem"
				key={label}
				onClick={() => {
					close();
					run();
				}}
			>
				{label}
			</button>
		);
	}
	return (
		<>
			<button type="button" className={styles.backdrop} aria-label="Close menu" onClick={close} />
			<div className={styles.popup} role="menu" style={place}>
				{link && item("Open link in new tab", () => act({ action: "new", url: link }))}
				{link && item("Copy link address", () => write(link))}
				{image && item("Open image in new tab", () => act({ action: "new", url: image }))}
				{image && item("Copy image address", () => write(image))}
				{text && editable && item("Cut", () => copy(true))}
				{text && item("Copy", () => write(text))}
				{editable && item("Paste", paste)}
				{item("Select all", () => act({ action: "key", key: "Control+a" }))}
				{!link && !image && !editable && !text && item("Back", () => act({ action: "back" }))}
				{!link && !image && !editable && !text && item("Reload", () => act({ action: "reload" }))}
			</div>
		</>
	);
}
