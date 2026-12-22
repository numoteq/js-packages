import { definePlugin, MediaRepository } from "emdash";
import type { MediaAccess } from "emdash";
import { getDb } from "emdash/runtime";

import { PLUGIN, type FileBlock, type FileBlockLabels } from "./index.js";

/** Documents and archives; images, video and audio have media types of their own. */
const DOCUMENTS = "application/";

type Fields = Record<string, unknown>;
type LibraryFile = Awaited<ReturnType<MediaAccess["list"]>>["items"][number];

/** The value of an option: the editor shows it on the block, so it starts with the file's name. */
const mediaOption = ({ id, filename }: Pick<LibraryFile, "id" | "filename">) =>
	`${filename} (${id})`;

const mediaId = (option: unknown) =>
	typeof option === "string" ? /\(([0-9A-Z]{26})\)$/.exec(option)?.[1] : undefined;

/**
 * Writes the picked file into every `file` block of an entry, in rich text fields and in the rich
 * text of page blocks, so a page renders it without a query. Returns nothing when there is nothing
 * to write. A file deleted from the library leaves the block as it is.
 */
async function fillFileBlocks(
	content: Fields,
	find: (id: string) => Promise<FileBlock["file"]>,
): Promise<Fields | undefined> {
	let filled = false;
	const visit = async (value: unknown): Promise<unknown> => {
		if (Array.isArray(value)) return Promise.all(value.map(visit));
		if (!value || typeof value !== "object") return value;
		const { _type: type, media } = value as Fields;
		if (type !== "file" || media === undefined) return visitFields(value as Fields);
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
async function publicFile(id: string): Promise<FileBlock["file"]> {
	const item = await new MediaRepository(await getDb()).findById(id);
	if (item?.status !== "ready") return undefined;
	const { filename, size, storageKey } = item;
	return { filename, url: `/_emdash/api/media/file/${storageKey}`, size };
}

async function allDocuments(media: MediaAccess, cursor?: string): Promise<LibraryFile[]> {
	const page = await media.list({ mimeType: DOCUMENTS, limit: 100, cursor });
	return page.cursor ? [...page.items, ...(await allDocuments(media, page.cursor))] : page.items;
}

/** Called by EmDash with the options of the `fileBlock()` descriptor. */
export function createPlugin(labels: FileBlockLabels = {}) {
	return definePlugin({
		...PLUGIN,
		capabilities: ["content:write", "media:read"],
		routes: {
			documents: {
				permission: "media:read",
				handler: async ({ media }) => {
					const documents = await allDocuments(media!);
					return {
						items: documents.map((file) => ({ id: mediaOption(file), name: file.filename })),
					};
				},
			},
		},
		hooks: {
			"content:beforeSave": async ({ content }) => fillFileBlocks(content, publicFile),
		},
		admin: {
			portableTextBlocks: [
				{
					type: "file",
					label: labels.block ?? "File",
					description: labels.description ?? "A document from the Media Library to download",
					category: "Media",
					icon: "link",
					fields: [
						{
							type: "select",
							action_id: "media",
							label: labels.file ?? "File (upload it to Media first)",
							options: [],
							optionsRoute: "documents",
						},
						{
							type: "text_input",
							action_id: "title",
							label: labels.title ?? "Title on the page (optional, otherwise the filename)",
						},
					],
				},
			],
		},
	});
}
