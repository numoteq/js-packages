import { portableTextToProsemirror } from "emdash";

import type { Data } from "./entry.js";
import type { PluginBlock } from "./render.js";

/** The media item an example refers to. */
interface Media {
	readonly id: string;
	readonly storageKey: string;
	readonly filename: string;
}

export interface Candidate {
	readonly type: string;
	readonly use: string;
	/**
	 * Whether the example's values are made up. Such an element is not tried on a page: it may rightly
	 * show nothing, break the page, or have the site ask another service for an address like that.
	 */
	readonly guessed?: boolean;
	/** The admin adds this one itself, and EmDash's server code cannot confirm it. */
	readonly adminOnly?: boolean;
	example(media: Media): Data;
	/** What saving adds to the example, for a render of something not saved. */
	saved?(media: Media): Data;
}

const url = ({ storageKey }: Media) => `/_emdash/api/media/file/${storageKey}`;
const text = (fields: Data, words: string): Data => ({
	_type: "block",
	...fields,
	markDefs: [],
	children: [{ _type: "span", text: words, marks: [] }],
});
/** A plain paragraph, which every rich text a visitor sees shows. */
export const paragraph = (key: string): Data => ({
	...text({ style: "normal" }, "Paragraph"),
	_key: key,
});
const cell = (words: string, header = false) => ({
	_type: "tableCell",
	_key: `cell-${words.toLowerCase().replaceAll(" ", "-")}`,
	content: [{ _type: "span", _key: "span", text: words }],
	...(header && { isHeader: true }),
});

/**
 * How EmDash writes the elements it may have. Only candidates: a site's agent hears of one only
 * after this EmDash's editor recognised it and this site's own page showed it.
 */
const BUILT_IN: readonly Candidate[] = [
	{
		type: "paragraph",
		use: "A paragraph. `marks` of a span: strong, em, underline, strike-through, code, or the _key of a link in markDefs.",
		example: () => ({
			_type: "block",
			style: "normal",
			markDefs: [{ _type: "link", _key: "link1", href: "https://example.com" }],
			children: [
				{ _type: "span", text: "Plain text, ", marks: [] },
				{ _type: "span", text: "bold", marks: ["strong"] },
				{ _type: "span", text: " and a link", marks: ["link1"] },
			],
		}),
	},
	{ type: "heading", use: "A heading, h2 to h6.", example: () => text({ style: "h2" }, "Heading") },
	{ type: "quote", use: "A quote.", example: () => text({ style: "blockquote" }, "Quote") },
	{
		type: "bullet list",
		use: "One item of a bullet list; items follow each other.",
		example: () => text({ style: "normal", listItem: "bullet", level: 1 }, "Item"),
	},
	{
		type: "numbered list",
		use: "One item of a numbered list; items follow each other.",
		example: () => text({ style: "normal", listItem: "number", level: 1 }, "Item"),
	},
	{
		type: "image",
		use: "A picture from the Media Library.",
		example: (media) => ({
			_type: "image",
			asset: { _ref: media.id, url: url(media) },
			alt: "What the picture shows",
			caption: "Optional caption",
			width: 1600,
			height: 900,
		}),
	},
	{
		type: "gallery",
		use: "Several pictures from the Media Library in a grid.",
		example: (media) => ({
			_type: "gallery",
			columns: 3,
			images: [
				{
					_type: "image",
					_key: "image1",
					asset: { _ref: media.id, url: url(media) },
					alt: "What the picture shows",
					width: 1600,
					height: 900,
				},
			],
		}),
	},
	{
		type: "video",
		use: "A video file from the Media Library, in a player.",
		example: (media) => ({
			_type: "video",
			asset: { _ref: media.id, url: url(media) },
			caption: "Optional caption",
			width: 1600,
			height: 900,
		}),
	},
	{
		type: "iframe",
		use: "A YouTube or Vimeo video, a map or another page, by the https address its service gives for embedding. Most ordinary page addresses refuse to be embedded and leave an empty frame, which the draft check cannot see.",
		example: () => ({
			_type: "iframe",
			src: "https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ",
			title: "What it is",
			width: 1600,
			height: 900,
			allowFullscreen: true,
		}),
	},
	{
		type: "table",
		use: "A table.",
		example: () => ({
			_type: "table",
			hasHeaderRow: true,
			rows: [
				{
					_type: "tableRow",
					_key: "row1",
					cells: [cell("Column 1", true), cell("Column 2", true)],
				},
				{ _type: "tableRow", _key: "row2", cells: [cell("Value 1"), cell("Value 2")] },
			],
		}),
	},
	{
		type: "code",
		use: "A block of source code.",
		example: () => ({ _type: "code", language: "html", code: "<p>Code</p>" }),
	},
	{
		type: "buttons",
		use: "One or more links that look like buttons.",
		adminOnly: true,
		example: () => ({
			_type: "buttons",
			layout: "horizontal",
			buttons: [
				{
					_type: "button",
					_key: "button1",
					text: "Button",
					url: "https://example.com",
					style: "default",
				},
			],
		}),
	},
	{ type: "break", use: "A dividing line.", example: () => ({ _type: "break" }) },
	{
		type: "htmlBlock",
		use: "Raw HTML, sanitized. Only for what no other element can do.",
		example: () => ({ _type: "htmlBlock", html: "<p>HTML</p>" }),
	},
];

/** The `file` block of this package, whose fields the generic form below cannot explain. */
const FILE_BLOCK: Pick<Candidate, "example" | "saved"> = {
	example: ({ id, filename }) => ({
		_type: "file",
		media: `${filename} (${id})`,
		title: "Optional title instead of the filename",
	}),
	saved: (media) => ({
		_type: "file",
		media: `${media.filename} (${media.id})`,
		title: "Optional title instead of the filename",
		file: { filename: media.filename, url: url(media), size: 1000 },
	}),
};

function pluginCandidate(plugin: string, block: PluginBlock): Candidate {
	const use = block.description ? `${block.label}: ${block.description}` : block.label;
	const known = { type: block.type, use };
	if (plugin === "file-block" && block.type === "file") return { ...known, ...FILE_BLOCK };
	// Without fields of its own, the editor asks for an address and stores it as `id`.
	const fields = block.fields?.flatMap(({ action_id: name, label, type, options }) =>
		name ? [[name, options?.[0]?.value ?? `<${label ?? name} (${type})>`]] : [],
	) ?? [["id", "<address>"]];
	return {
		...known,
		guessed: true,
		example: () => ({ _type: block.type, ...Object.fromEntries(fields) }),
	};
}

const UNKNOWN = "[Unknown block type:";

/** Whether the editor of the installed EmDash knows an element of this shape. */
function inEditor(example: Data): boolean {
	try {
		const blocks = [{ _key: "key", ...example }] as Parameters<typeof portableTextToProsemirror>[0];
		return !JSON.stringify(portableTextToProsemirror(blocks)).includes(UNKNOWN);
	} catch {
		return false;
	}
}

/** Stands for a file in renders and is never requested; the ID has the form of a real one. */
export const SAMPLE_MEDIA: Media = {
	id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
	storageKey: "01ARZ3NDEKTSV4RRFFQ69G5FAV.bin",
	filename: "sample.bin",
};
/** What the examples say instead of a file. */
export const MEDIA_NAMES: Media = {
	id: "<id>",
	storageKey: "<storageKey>",
	filename: "<filename>",
};

/** Everything the site's editor offers, as far as the server can tell. */
export function candidates(
	plugins: Record<string, { enabled?: boolean; portableTextBlocks?: PluginBlock[] }>,
): Candidate[] {
	const added = Object.entries(plugins).flatMap(([id, { enabled, portableTextBlocks }]) =>
		enabled === false ? [] : (portableTextBlocks ?? []).map((block) => pluginCandidate(id, block)),
	);
	const replaced = new Set(added.map(({ type }) => type));
	return [
		...BUILT_IN.filter(
			({ type, adminOnly, example }) =>
				!replaced.has(type) && (adminOnly || inEditor(example(SAMPLE_MEDIA))),
		),
		...added,
	];
}
