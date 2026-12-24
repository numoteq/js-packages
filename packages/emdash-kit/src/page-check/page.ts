import { Parser } from "htmlparser2";

/** What a visitor meets on a page, in reading order. Links within the page are left out. */
export type Shown =
	| { type: "heading"; level: number; text: string }
	| { type: "text"; text: string }
	| { type: "link"; text: string; href: string }
	| { type: "file"; text: string; href: string }
	| { type: "image"; src: string; alt: string }
	| { type: "video" | "audio" | "embed"; src: string };

export interface PageContent {
	readonly shown: Shown[];
	/** How many HTML elements the body has. */
	readonly size: number;
	/** Every element, text and address of the body; equal for two pages that show the same. */
	readonly print: string;
}

/** Never shown as they stand, or drawn by a script whose output is not here. */
const IGNORED = new Set(["script", "style", "noscript", "svg"]);
/** The site's own frame, the same on every page. */
const FRAME = new Set(["nav", "footer", "dialog"]);
/** Text after one of these starts a new line of the page. */
const INLINE = new Set(
	"a abbr b bdi bdo br cite code data dfn em i kbd mark q s samp small span strong sub sup time u var wbr".split(
		" ",
	),
);
const HEADING = /^h[1-6]$/;

/**
 * The notes EmDash and astro-portabletext leave for a developer in place of a block or an element
 * nobody renders: one shows only in `astro dev`, the other is hidden.
 */
const isNote = (attributes: Record<string, string>) =>
	"data-emdash-missing-block" in attributes ||
	("data-portabletext-unknown" in attributes && /display:\s*none/.test(attributes.style ?? ""));

/**
 * What a frame shows, also one that waits for a click or a consent with its address aside. A frame
 * with neither is an empty area, as when the cleaning of raw HTML took its address away.
 */
const frameAddress = ({ src, srcdoc, ...rest }: Record<string, string>) =>
	src ||
	(srcdoc && "srcdoc") ||
	Object.entries(rest).find(
		([name, value]) => name.startsWith("data-") && /^(https?:)?\/\//.test(value),
	)?.[1];

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

/** The image file an optimised address (`/_image?href=…`, `/cdn-cgi/image/…`) was made from. */
function original(src: string): string {
	const query = src.indexOf("?");
	return (query === -1 ? null : new URLSearchParams(src.slice(query)).get("href")) ?? src;
}

/** Reads a page's body, and lists what it shows besides the site's menus and footer. */
export function readPage(html: string): PageContent {
	const shown: Shown[] = [];
	const seen: string[] = [];
	let size = 0;
	let body = 0;
	let frame = 0;
	let ignored = 0;
	let media: { type: "video" | "audio"; src: string } | undefined;
	let heading = 0;
	let link: { href: string; file: boolean; text: string } | undefined;
	let line = "";
	let links: Array<Extract<Shown, { href: string }>> = [];
	/** The open elements; `hollow` when there is an empty frame inside. */
	const open: Array<{ size: number; seen: number; hollow: boolean }> = [];

	/** A line's links follow it, so a sentence stays whole. */
	const endLine = () => {
		const text = tidy(line);
		// A line that is one link is told by the link.
		const same = links.length === 1 && links[0]!.type === "link" && links[0]!.text === text;
		if (heading && text) shown.push({ type: "heading", level: heading, text });
		else if (text && !same) shown.push({ type: "text", text });
		shown.push(...links);
		line = "";
		links = [];
	};
	const add = (item: Shown) => {
		endLine();
		shown.push(item);
	};

	const parser = new Parser(
		{
			onopentag(name, attributes) {
				if (name === "body") body++;
				if (!body) return;
				if (ignored || IGNORED.has(name) || isNote(attributes)) {
					ignored++;
					return;
				}
				const frameSrc = name === "iframe" ? frameAddress(attributes) : undefined;
				open.push({ size, seen: seen.length, hollow: name === "iframe" && !frameSrc });
				size++;
				const { src, href, alt = "" } = attributes;
				seen.push(`<${name} ${src ?? ""} ${href ?? ""} ${alt}>`);
				// An island drawn only in the browser: what it was given is all there is to compare.
				if (attributes.client === "only") seen.push(attributes.props ?? "");
				if (FRAME.has(name)) frame++;
				if (frame) return;
				if (!INLINE.has(name)) endLine();
				if (HEADING.test(name)) heading = Number(name[1]);
				else if (name === "br") line += " ";
				else if (name === "a" && href) link = { href, file: "download" in attributes, text: "" };
				else if (name === "img") add({ type: "image", src: original(src ?? ""), alt });
				else if (frameSrc) add({ type: "embed", src: frameSrc });
				else if (name === "video" || name === "audio") media = { type: name, src: src ?? "" };
				else if (name === "source" && media) media.src ||= src ?? "";
			},
			ontext(text) {
				if (!body || ignored) return;
				if (text.trim()) seen.push(tidy(text));
				if (frame) return;
				line += text;
				if (link) link.text += text;
			},
			onclosetag(name) {
				if (!body) return;
				if (ignored) {
					ignored--;
					return;
				}
				const element = open.pop();
				// An empty frame shows nothing, and neither does what holds nothing else.
				if (element?.hollow && size === element.size + 1 && seen.length === element.seen + 1) {
					size = element.size;
					seen.length = element.seen;
					const parent = open.at(-1);
					if (parent) parent.hollow = true;
				}
				if (FRAME.has(name)) frame--;
				else if (!frame) {
					if (!INLINE.has(name)) endLine();
					if (HEADING.test(name)) heading = 0;
					else if (name === "a" && link) {
						const { href, file, text } = link;
						link = undefined;
						// The "#" beside a heading says nothing, and a file's text is its own item.
						if (file || !/[\p{L}\p{N}]/u.test(text))
							line = line.slice(0, line.length - text.length);
						if (!href.startsWith("#")) {
							links.push({ type: file ? "file" : "link", text: tidy(text), href });
						}
					} else if (name === media?.type) {
						add(media);
						media = undefined;
					}
				}
				if (name === "body") body--;
			},
		},
		{ decodeEntities: true, lowerCaseTags: true, recognizeSelfClosing: false },
	);
	parser.end(html);
	endLine();
	return { shown, size, print: seen.join("\n") };
}
