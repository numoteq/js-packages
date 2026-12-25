import { describe, expect, it, vi } from "vitest";

import { fileBlock } from "../src/file-block/index.js";
import { createPlugin } from "../src/file-block/plugin.js";

const word = {
	id: "01MADBPVD8RRMHG0GM7FS0CJB0",
	filename: "price list (2026).docx",
	storageKey: "01MADBPVCW3DZ.docx",
	size: 941,
	status: "ready",
};
const file = {
	filename: word.filename,
	url: "/_emdash/api/media/file/01MADBPVCW3DZ.docx",
	size: word.size,
};
const picked = {
	_type: "file",
	_key: "f",
	media: "price list (2026).docx (01MADBPVD8RRMHG0GM7FS0CJB0)",
	title: "Prices",
};

vi.mock("emdash/runtime", () => ({ getDb: async () => ({}) }));
vi.mock("emdash", async (original) => ({
	...(await original<typeof import("emdash")>()),
	MediaRepository: class {
		findById = async (id: string) => (id === word.id ? word : null);
	},
}));

const recording = { ...word, id: "01MADBPVF2B7K1Q7T4C5Y9RZ3E", filename: "interview.mp3" };
const context = {
	media: {
		list: async ({ mimeType, cursor }: { mimeType: string; cursor?: string }) =>
			mimeType === "audio/"
				? { items: [recording] }
				: cursor
					? { items: [{ ...word, id: "01MADBPVE47P7XMGHM3NTAPKJM", filename: "b.pdf" }] }
					: { items: [word], cursor: "next" },
	},
} as never;

const save = (content: Record<string, unknown>) =>
	createPlugin().hooks["content:beforeSave"]!.handler(
		{ content, collection: "posts", isNew: false },
		context,
	);

describe("file block", () => {
	it("offers every document of the library, by name", async () => {
		expect(await createPlugin().routes!.documents!.handler(context)).toEqual({
			items: [
				{ id: picked.media, name: word.filename },
				{ id: "b.pdf (01MADBPVE47P7XMGHM3NTAPKJM)", name: "b.pdf" },
			],
		});
	});

	it("offers the library's recordings in the audio block", async () => {
		const [, audio] = createPlugin().admin.portableTextBlocks!;
		expect(audio).toMatchObject({ type: "audio", label: "Audio" });
		const { optionsRoute } = audio!.fields![0] as { optionsRoute: string };
		expect(await createPlugin().routes![optionsRoute]!.handler(context)).toEqual({
			items: [{ id: "interview.mp3 (01MADBPVF2B7K1Q7T4C5Y9RZ3E)", name: "interview.mp3" }],
		});
	});

	it.each(["file", "audio"])(
		"writes the file into %s blocks of a rich text field and of a page block's rich text",
		async (type) => {
			const block = { ...picked, _type: type };
			const text = { _type: "block", _key: "t", children: [] };
			const section = { _type: "rich_text", _key: "r", _version: 1 };
			expect(
				await save({
					title: "Prices",
					content: [text, block],
					layout: [{ ...section, content: [block] }],
				}),
			).toEqual({
				title: "Prices",
				content: [text, { ...block, file }],
				layout: [{ ...section, content: [{ ...block, file }] }],
			});
		},
	);

	it("replaces the previous file by another pick", async () => {
		const previous = { filename: "old.pdf", url: "/old.pdf", size: 1 };
		expect(await save({ content: [{ ...picked, file: previous }] })).toEqual({
			content: [{ ...picked, file }],
		});
	});

	it("leaves an entry alone without a file block, without a pick and with a deleted file", async () => {
		const deleted = { ...picked, media: "old.pdf (01MADBPVE47P7XMGHM3NTAPKJM)", file };
		const blocks = [{ _type: "block" }, { _type: "file", media: "" }, deleted];
		expect(await save({ content: blocks })).toBeUndefined();
	});

	it("passes the site's labels and components to EmDash", () => {
		const components = new URL("file:///site/src/block-components.ts");
		const descriptor = fileBlock({
			components,
			labels: { block: "Soubor ke stažení", audio: { block: "Nahrávka" } },
		});
		expect(descriptor.componentsEntry).toBe("file:///site/src/block-components.ts");
		expect(createPlugin(descriptor.options).admin.portableTextBlocks).toMatchObject([
			{ type: "file", label: "Soubor ke stažení" },
			{ type: "audio", label: "Nahrávka" },
		]);
	});
});
