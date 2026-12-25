import { definePlugin, MediaRepository } from "emdash";
import type { MediaAccess, PluginRoute, PortableTextBlockConfig } from "emdash";
import { getDb } from "emdash/runtime";

import { PLUGIN, type AudioBlock, type FileBlock, type FileBlockLabels } from "./index.js";

/**
 * The blocks: the media types each one offers, the route that lists them, and the English texts.
 * Every document and archive is `application/`; images and videos have blocks of EmDash's own.
 */
const BLOCKS = {
	file: {
		mimeType: "application/",
		route: "documents",
		label: "File",
		description: "A document from the Media Library to download",
		select: "File (upload it to Media first)",
	},
	audio: {
		mimeType: "audio/",
		route: "recordings",
		label: "Audio",
		description: "A recording from the Media Library to play",
		select: "Recording (upload it to Media first)",
	},
} as const;

type BlockType = (FileBlock | AudioBlock)["_type"];
type PickedFile = (FileBlock | AudioBlock)["file"];
type Fields = Record<string, unknown>;
type LibraryFile = Awaited<ReturnType<MediaAccess["list"]>>["items"][number];

/** The value of an option: the editor shows it on the block, so it starts with the file's name. */
const mediaOption = ({ id, filename }: Pick<LibraryFile, "id" | "filename">) =>
	`${filename} (${id})`;

const mediaId = (option: unknown) =>
	typeof option === "string" ? /\(([0-9A-Z]{26})\)$/.exec(option)?.[1] : undefined;

/**
 * Writes the picked file into every such block of an entry, in rich text fields and in the rich
 * text of page blocks, so a page renders it without a query. Returns nothing when there is nothing
 * to write. A file deleted from the library leaves the block as it is.
 */
async function fillBlocks(
	content: Fields,
	find: (id: string) => Promise<PickedFile>,
): Promise<Fields | undefined> {
	let filled = false;
	const visit = async (value: unknown): Promise<unknown> => {
		if (Array.isArray(value)) return Promise.all(value.map(visit));
		if (!value || typeof value !== "object") return value;
		const { _type: type, media } = value as Fields;
		if (!Object.hasOwn(BLOCKS, String(type)) || media === undefined)
			return visitFields(value as Fields);
		const id = mediaId(media);
		const file = id ? await find(id) : undefined;
		if (!file) return value;
		filled = true;
		return { ...value, file };
	};
	const visitFields = async (fields: Fields): Promise<Fields> =>
		Object.fromEntries(
			await Promise.all(
				Object.entries(fields).map(async ([key, value]) => [key, await visit(value)] as const),
			),
		);
	const next = await visitFields(content);
	return filled ? next : undefined;
}

/**
 * A file of the library with its public address. The `url` EmDash gives plugins (`ctx.media`) is
 * the admin's: a visitor who is not signed in gets 401 there.
 */
async function publicFile(id: string): Promise<PickedFile> {
	const item = await new MediaRepository(await getDb()).findById(id);
	if (item?.status !== "ready") return undefined;
	const { filename, size, storageKey } = item;
	return { filename, url: `/_emdash/api/media/file/${storageKey}`, size };
}

async function allFiles(
	media: MediaAccess,
	mimeType: string,
	cursor?: string,
): Promise<LibraryFile[]> {
	const page = await media.list({ mimeType, limit: 100, cursor });
	return page.cursor
		? [...page.items, ...(await allFiles(media, mimeType, page.cursor))]
		: page.items;
}

/** The select of a block, filled when an editor opens it. */
const filesRoute = (type: BlockType): PluginRoute => ({
	permission: "media:read",
	handler: async ({ media }) => {
		const files = await allFiles(media!, BLOCKS[type].mimeType);
		return { items: files.map((file) => ({ id: mediaOption(file), name: file.filename })) };
	},
});

function editorBlock(
	type: BlockType,
	labels: FileBlockLabels["audio"] = {},
): PortableTextBlockConfig {
	const { route, label, description, select } = BLOCKS[type];
	return {
		type,
		label: labels.block ?? label,
		description: labels.description ?? description,
		category: "Media",
		icon: "link",
		fields: [
			{
				type: "select",
				action_id: "media",
				label: labels.file ?? select,
				options: [],
				optionsRoute: route,
			},
			{
				type: "text_input",
				action_id: "title",
				label: labels.title ?? "Title on the page (optional, otherwise the filename)",
			},
		],
	};
}

/** Called by EmDash with the options of the `fileBlock()` descriptor. */
export function createPlugin(labels: FileBlockLabels = {}) {
	return definePlugin({
		...PLUGIN,
		capabilities: ["content:write", "media:read"],
		routes: {
			[BLOCKS.file.route]: filesRoute("file"),
			[BLOCKS.audio.route]: filesRoute("audio"),
		},
		hooks: {
			"content:beforeSave": async ({ content }) => fillBlocks(content, publicFile),
		},
		admin: {
			portableTextBlocks: [editorBlock("file", labels), editorBlock("audio", labels.audio)],
		},
	});
}
