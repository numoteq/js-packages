import type { APIContext } from "astro";
import {
	BlockTypeRegistry,
	ContentRepository,
	getRequestContext,
	RevisionRepository,
	SchemaRegistry,
} from "emdash";
import { runMigrations } from "emdash/db";
import { createDialect } from "emdash/db/sqlite";
import { Kysely } from "kysely";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { pageCheck, pageCheckRenderer } from "../src/page-check/index.js";
import { MAX_MARKS } from "../src/page-check/edit.js";
import { onRequest } from "../src/page-check/middleware.js";
import { readPage } from "../src/page-check/page.js";
import { createPlugin } from "../src/page-check/plugin.js";
import { database, getDb } from "./stubs/emdash-runtime.js";
import { site } from "./stubs/site.js";

type Data = Record<string, unknown>;
const ORIGIN = "https://site.test";
const FILE = "01HZZZZZZZZZZZZZZZZZZZZZZZ";
const url = (key: string) => `/_emdash/api/media/file/${key}`;

const text = (words: string, fields: Data = {}): Data => ({
	_type: "block",
	_key: words,
	style: "normal",
	markDefs: [],
	children: [{ _type: "span", _key: "s", text: words, marks: [] }],
	...fields,
});
const video = { _type: "video", _key: "v", asset: { _ref: FILE, url: url(`${FILE}.mp4`) } };
const youtube = {
	_type: "iframe",
	_key: "y",
	src: "https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ",
};
const file = {
	_type: "file",
	_key: "f",
	media: `price.pdf (${FILE})`,
	file: { filename: "price.pdf", url: url(`${FILE}.pdf`), size: 10 },
};
const audio = {
	_type: "audio",
	_key: "a",
	media: `talk.mp3 (${FILE})`,
	file: { filename: "talk.mp3", url: url(`${FILE}.mp3`), size: 10 },
};

const frame = (attributes: string, key: string): Data => ({
	_type: "htmlBlock",
	_key: key,
	html: `<iframe ${attributes}></iframe>`,
});

/** A small site: some elements have a renderer, the rest leave the library's hidden note. */
const RENDERERS: Record<string, (value: Data) => string> = {
	block: (value) =>
		`<${value.style === "h2" ? "h2" : "p"}>${(value.children as Data[]).map((each) => each.text).join("")}</${value.style === "h2" ? "h2" : "p"}>`,
	video: (value) => `<video src="${(value.asset as Data).url}" controls></video>`,
	iframe: (value) => `<template><iframe src="${value.src}"></iframe></template>`,
	file: (value) => {
		const { url: href, filename } = value.file as Data;
		return `<a href="${href}" download>${filename}</a>`;
	},
	audio: (value) => `<audio controls><source src="${(value.file as Data).url}"></audio>`,
	break: () => "<hr>",
	// EmDash's cleaning of the markup can take a frame's address away.
	htmlBlock: (value) => `<div>\n${value.html}\n</div>`,
	map: () => {
		throw new Error("Invalid address");
	},
};
const richText = (value: unknown) =>
	((value ?? []) as Data[])
		.map(
			(each) =>
				RENDERERS[each._type as string]?.(each) ??
				`<div style="display:none" data-portabletext-unknown="type">missing ${each._type}</div>`,
		)
		.join("");

const parse = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value);

/** The page of a post, as an EmDash site answers it: the draft only to the entry's preview. */
async function postPage(slug: string): Promise<Response> {
	const db = (await getDb()) as Kysely<any>;
	const row = await db
		.selectFrom("ec_posts")
		.selectAll()
		.where("slug", "=", slug)
		.executeTakeFirst();
	const preview = getRequestContext()?.preview;
	const inPreview = preview?.collection === "posts" && preview.id === row?.id;
	if (!row || (row.status !== "published" && !inPreview)) {
		return new Response("<body>Not found</body>", { status: 404 });
	}
	let { title, body, layout, pictures } = row;
	if (inPreview && row.draft_revision_id) {
		const { data } = await db
			.selectFrom("revisions")
			.select("data")
			.where("id", "=", row.draft_revision_id)
			.executeTakeFirstOrThrow();
		({ title, body, layout, pictures } = JSON.parse(data));
	}
	const blocks = ((parse(layout) ?? []) as Data[])
		.map((block) => {
			if (block._type === "text") return `<section>${richText(block.body)}</section>`;
			if (block._type === "banner" && block.visible)
				return `<a href="${block.cta_href}">${block.cta_label}</a>`;
			return "";
		})
		.join("");
	const photos = ((parse(pictures) ?? []) as Data[])
		.map((each) => (each._type === "image" ? `<img src="${(each.asset as Data).url}">` : ""))
		.join("");
	if (((parse(body) ?? []) as Data[]).some(({ _type }) => _type === "crash")) {
		const cutShort = new ReadableStream({
			start(stream) {
				stream.enqueue(new TextEncoder().encode(`<html><body><h1>${title}</h1>`));
				stream.error(new Error("A component threw"));
			},
		});
		return new Response(cutShort, { headers: { "content-type": "text/html" } });
	}
	return new Response(
		`<html><head><meta name="description" content='${JSON.stringify(body)}'></head>` +
			`<body><nav>Menu</nav><main><h1>${title}</h1>${richText(parse(body))}${blocks}${photos}</main></body></html>`,
		{ headers: { "content-type": "text/html", "cache-control": "public, max-age=60" } },
	);
}

const answer = (request: Request) => {
	const { pathname } = new URL(request.url);
	return pathname === "/old" || pathname === "/posts/moved"
		? Response.redirect(`${ORIGIN}/posts/hello`)
		: postPage(pathname.slice(7));
};
/** A request passing the middleware, as the site's own handler would send it. */
const visit = async (request: Request, locals: Data = {}, next = async () => answer(request)) =>
	(await onRequest(
		{ url: new URL(request.url), request, locals, cache: undefined } as unknown as APIContext,
		next,
	)) as Response;

const plugin = createPlugin();
const plugins = {
	"file-block": {
		portableTextBlocks: [
			{ type: "file", label: "File" },
			{ type: "audio", label: "Audio" },
		],
	},
	maps: {
		portableTextBlocks: [
			{
				type: "map",
				label: "Map",
				fields: [{ type: "text_input", action_id: "place", label: "Place" }],
			},
		],
	},
	off: { enabled: false, portableTextBlocks: [{ type: "poll", label: "Poll" }] },
};
/** Calls a tool the way EmDash's MCP endpoint does, inside a signed-in request. */
async function call(route: "rich-text" | "draft", input: Data, tokenScopes?: string[]) {
	const request = new Request(`${ORIGIN}/_emdash/api/mcp`, { method: "POST" });
	let result: any;
	const emdash = { getManifest: async () => ({ plugins }) };
	await visit(request, { emdash, tokenScopes }, async () => {
		result = await plugin.routes[route]!.handler({ input, request } as never);
		return new Response();
	});
	return result;
}

let content: ContentRepository;
const post = async (slug: string, data: Data, status = "published") =>
	(await content.create({ type: "posts", slug, status, data: { title: slug, ...data } } as never))
		.id;
/** Saves a draft over the published content. */
async function draft(id: string, data: Data) {
	const { id: revision } = await new RevisionRepository(database.db as never).create({
		collection: "posts",
		entryId: id,
		data,
	});
	await (database.db as unknown as Kysely<any>)
		.updateTable("ec_posts")
		.set({ draft_revision_id: revision })
		.where("id", "=", id)
		.execute();
}

/** Everything stored about the posts. */
const dump = async () =>
	JSON.stringify([
		await (database.db as any).selectFrom("ec_posts").selectAll().execute(),
		await (database.db as any).selectFrom("revisions").selectAll().execute(),
	]);
const namesIn = (elements: Array<{ type: string }>) => elements.map(({ type }) => type);

beforeAll(() => {
	site.handle = (request) => visit(request);
});

beforeEach(async () => {
	const db = new Kysely<any>({ dialect: createDialect({ url: ":memory:" } as never) });
	database.db = db as never;
	await runMigrations(db);
	const schema = new SchemaRegistry(db);
	await new BlockTypeRegistry(db).createBlockType({
		slug: "text",
		label: "Text",
		fields: [{ slug: "body", label: "Body", type: "portableText" }],
	});
	await new BlockTypeRegistry(db).createBlockType({
		slug: "forgotten",
		label: "A block the site has no component for",
		fields: [{ slug: "body", label: "Body", type: "portableText" }],
	});
	// Shown only when the editor switches it on.
	await new BlockTypeRegistry(db).createBlockType({
		slug: "banner",
		label: "Banner",
		fields: [
			{ slug: "cta_label", label: "Label", type: "string" },
			{ slug: "cta_href", label: "Link", type: "url" },
			{ slug: "wide", label: "Wide", type: "boolean" },
			{ slug: "visible", label: "Visible", type: "boolean" },
		],
	});
	// Shows a field of the entry; stores nothing but its look.
	await new BlockTypeRegistry(db).createBlockType({
		slug: "facts",
		label: "Facts",
		fields: [
			{
				slug: "look",
				label: "Look",
				type: "select",
				validation: { options: ["plain", "boxed"] },
			},
		],
	});
	await schema.createCollection({ slug: "posts", label: "Posts", urlPattern: "/posts/{slug}" });
	await schema.createField("posts", { slug: "title", label: "Title", type: "string" });
	await schema.createField("posts", { slug: "body", label: "Body", type: "portableText" });
	// Two fields as sites have them: a copy no page reads, and one shown only as pictures.
	await schema.createField("posts", { slug: "copy", label: "Copy", type: "portableText" });
	await schema.createField("posts", { slug: "pictures", label: "Pictures", type: "portableText" });
	await schema.createField("posts", {
		slug: "layout",
		label: "Layout",
		type: "blocks",
		validation: { allowedTypes: ["text", "forgotten", "banner", "facts"] },
	});
	await schema.createCollection({ slug: "notes", label: "Notes" });
	await schema.createField("notes", { slug: "body", label: "Body", type: "portableText" });
	await db
		.insertInto("media")
		.values(
			["mp4", "pdf", "mp3"].map((extension) => ({
				id: `${FILE}-${extension}`,
				filename: `file.${extension}`,
				mime_type: "application/octet-stream",
				storage_key: `${FILE}.${extension}`,
			})),
		)
		.execute();
	content = new ContentRepository(db);
});

describe("draft", () => {
	it("lists what the page shows of the draft of a published entry", async () => {
		const id = await post("hello", { body: [text("Published")] });
		await draft(id, {
			title: "Draft title",
			body: [text("Section", { style: "h2" }), text("Drafted"), video, youtube, file, audio],
		});

		const report = await call("draft", { collection: "posts", id: "hello" });
		expect(report).toMatchObject({
			page: "/posts/hello",
			showing: "draft",
			result: "All 6 stored elements show on the page.",
			does_not_show: [],
			not_sure: [],
			missing_files: [],
			on_page: [
				{ type: "heading", level: 1, text: "Draft title" },
				{ type: "heading", level: 2, text: "Section" },
				{ type: "text", text: "Drafted" },
				{ type: "video", src: url(`${FILE}.mp4`) },
				{ type: "embed", src: youtube.src },
				{ type: "file", text: "price.pdf", href: url(`${FILE}.pdf`) },
				{ type: "audio", src: url(`${FILE}.mp3`) },
			],
		});
		const visitor = await (await visit(new Request(`${ORIGIN}/posts/hello`))).text();
		expect(visitor).toContain("Published");
		expect(visitor).not.toContain("Drafted");
	});

	it("names the elements and the blocks that put nothing on the page", async () => {
		await post(
			"hello",
			{
				body: [text("Seen"), text(""), { _type: "youtube", _key: "u", url: youtube.src }],
				layout: [
					{
						_type: "text",
						_key: "a",
						_version: 1,
						body: [text("In a block"), { _type: "poll", _key: "p" }],
					},
					{ _type: "forgotten", _key: "b", _version: 1, body: [text("Lost words")] },
				],
			},
			"draft",
		);

		const report = await call("draft", { collection: "posts", id: "hello" });
		expect(report.showing).toBe("unpublished entry");
		expect(report.does_not_show).toEqual([
			{ type: "youtube", where: "body[2]" },
			{ type: "poll", where: "layout[0].body[1]" },
			{ type: "forgotten", where: "layout[1]", text: "Lost words" },
		]);
		expect(report.not_sure).toEqual([]);
	});

	it("does not take a text in the page's head for shown", async () => {
		site.handle = (request) =>
			visit(request, {}, async () => {
				const page = await (await answer(request)).text();
				return new Response(page.replace(/<main>.*<\/main>/, "<main></main>"));
			});
		await post("hello", { body: [text("Only in the description")] });
		const report = await call("draft", { collection: "posts", id: "hello" });
		site.handle = (request) => visit(request);
		expect(report.fields_not_on_page).toEqual(["body"]);
	});

	describe("a block that shows nothing by the editor's choice", () => {
		const banner = {
			_type: "banner",
			_key: "b",
			_version: 1,
			cta_label: "Tickets",
			cta_href: "/tickets",
		};

		it("is listed apart when one of its switches is off", async () => {
			await post("hello", {
				body: [text("Seen")],
				layout: [{ ...banner, wide: false, visible: false }],
			});
			const report = await call("draft", { collection: "posts", id: "hello" });
			expect(report).toMatchObject({
				does_not_show: [],
				not_sure: [],
				fields_not_on_page: [],
				off_or_empty: [{ type: "banner", where: "layout[0]", why: "`visible` is off" }],
			});
			expect(report.result).toBe(
				"All other 1 stored elements show on the page. 1 blocks are switched off or empty, see off_or_empty.",
			);
		});

		it("is listed apart when it holds nothing of its own", async () => {
			const facts = { _type: "facts", _key: "f", _version: 1, look: "boxed" };
			await post("hello", { body: [text("Seen")], layout: [facts] });
			const report = await call("draft", { collection: "posts", id: "hello" });
			expect(report).toMatchObject({
				does_not_show: [],
				off_or_empty: [{ type: "facts", where: "layout[0]", why: "It holds no content" }],
			});
		});

		it("is not mistaken for a block that is broken whatever its switches say", async () => {
			const lost = { _type: "forgotten", _key: "l", _version: 1, body: [text("Lost words")] };
			await post("hello", { body: [text("Seen")], layout: [{ ...banner, visible: false }, lost] });
			const report = await call("draft", { collection: "posts", id: "hello" });
			expect(report.does_not_show).toMatchObject([{ type: "forgotten", where: "layout[1]" }]);
			expect(report.off_or_empty).toMatchObject([{ type: "banner", where: "layout[0]" }]);
			expect(report.result).toContain("1 of 3 stored elements put nothing on the page");
		});
	});

	it("does not take a frame without an address for shown", async () => {
		await post("hello", {
			body: [
				text("Seen"),
				frame('width="1600" height="900"', "empty"),
				{ _type: "break", _key: "line" },
				frame(`src="${youtube.src}"`, "full"),
				frame(`data-src="${youtube.src}"`, "lazy"),
			],
		});
		const report = await call("draft", { collection: "posts", id: "hello" });
		expect(report.does_not_show).toMatchObject([{ type: "htmlBlock", where: "body[1]" }]);
		expect(report.on_page.filter(({ type }: { type: string }) => type === "embed")).toEqual([
			{ type: "embed", src: youtube.src },
			{ type: "embed", src: youtube.src },
		]);
	});

	describe("a field the page does not read", () => {
		const LAYOUT = [{ _type: "text", _key: "a", _version: 1, body: [text("Visible")] }];
		const poll = { _type: "poll", _key: "p" };

		it("is named once and is no fault of the draft", async () => {
			const gone = { ...video, asset: { _ref: "x", url: url("gone.mp4") } };
			await post("hello", { copy: [text("Visible"), gone, poll], layout: LAYOUT });
			const report = await call("draft", { collection: "posts", id: "hello" });
			expect(report).toMatchObject({
				fields_not_on_page: ["copy"],
				does_not_show: [],
				not_sure: [],
				missing_files: [],
			});
			expect(report.result).toBe(
				"All 2 stored elements show on the page. The page shows nothing from copy: nobody sees what is written there.",
			);
		});

		it("is not mistaken for a field that holds one broken element", async () => {
			await post("hello", { body: [poll], layout: LAYOUT });
			const report = await call("draft", { collection: "posts", id: "hello" });
			expect(report.fields_not_on_page).toEqual([]);
			expect(report.does_not_show).toEqual([{ type: "poll", where: "body[0]" }]);
			expect(report.result).toBe("1 of 3 stored elements put nothing on the page.");
		});

		it("is not mistaken for a layout whose only block has no component", async () => {
			const layout = [{ _type: "forgotten", _key: "b", _version: 1, body: [text("Lost")] }];
			await post("hello", { layout });
			const report = await call("draft", { collection: "posts", id: "hello" });
			expect(report.fields_not_on_page).toEqual([]);
			expect(report.does_not_show).toMatchObject([{ type: "forgotten" }]);
		});

		it("is not mistaken for a field shown only as pictures", async () => {
			const image = { _type: "image", _key: "i", asset: { _ref: FILE, url: url(`${FILE}.jpg`) } };
			await post("hello", { pictures: [image, poll] });
			const report = await call("draft", { collection: "posts", id: "hello" });
			expect(report.fields_not_on_page).toEqual([]);
			expect(report.does_not_show).toEqual([{ type: "poll", where: "pictures[1]" }]);
		});

		it("does not use up the marks, however long it is", async () => {
			const copy = Array.from({ length: MAX_MARKS + 10 }, (_, index) => text(`Line ${index}`));
			const layout = [{ ...LAYOUT[0], body: [text("Visible"), poll] }];
			await post("hello", { copy, layout });
			const report = await call("draft", { collection: "posts", id: "hello" });
			expect(report.fields_not_on_page).toEqual(["copy"]);
			expect(report.does_not_show).toEqual([{ type: "poll", where: "layout[0].body[1]" }]);
			expect(report.result).toContain("1 of 3 stored elements");
		});

		it("is named where the entry's address leads to another page", async () => {
			await post("hello", { body: [text("Elsewhere")] });
			await post("moved", { body: [text("Mine")], layout: LAYOUT });
			const report = await call("draft", { collection: "posts", id: "moved" });
			expect(report.fields_not_on_page).toEqual(["body", "layout"]);
			expect(report.does_not_show).toEqual([]);
			expect(report.result).toContain("/posts/moved leads to /posts/hello");
		});
	});

	it("says how much of a very long text it checked", async () => {
		const body = Array.from({ length: MAX_MARKS + 10 }, (_, index) => text(`Line ${index}`));
		await post("hello", { body });
		const report = await call("draft", { collection: "posts", id: "hello" });
		expect(report.result).toBe(
			`Only the first ${MAX_MARKS} of ${MAX_MARKS + 10} elements were checked.`,
		);
	});

	it("finds no fault in an entry without content or with blank blocks", async () => {
		await post("hello", { body: [], copy: [] });
		await post("blank", {
			layout: [{ _type: "text", _key: "a", _version: 1, body: [text("")] }],
		});
		const reports = await Promise.all(
			["hello", "blank"].map((id) => call("draft", { collection: "posts", id })),
		);
		for (const report of reports) {
			expect(report).toMatchObject({
				result: "The entry holds no rich text and no layout blocks.",
				fields_not_on_page: [],
				does_not_show: [],
				not_sure: [],
			});
		}
	});

	it("names files the Media Library does not have", async () => {
		const gone = { ...video, asset: { _ref: "x", url: url("gone.mp4") } };
		await post("hello", { body: [gone] });
		const report = await call("draft", { collection: "posts", id: "hello" });
		expect(report.missing_files).toEqual(["gone.mp4"]);
	});

	it("follows the site's redirects and reads another page on request", async () => {
		await post("hello", { body: [text("Here")] });
		const report = await call("draft", { collection: "posts", id: "hello", page: "/old" });
		expect(report).toMatchObject({ page: "/posts/hello", does_not_show: [] });
	});

	it("says so when the page fails", async () => {
		await post("hello", { body: [text("Here")] });
		const report = await call("draft", { collection: "posts", id: "hello", page: "/posts/none" });
		expect(report.result).toContain("404");
		expect(report.not_sure).toHaveLength(1);
	});

	it("says so when an element breaks the page while it is sent", async () => {
		await post("hello", { body: [text("Here"), { _type: "crash", _key: "c" }] });
		const report = await call("draft", { collection: "posts", id: "hello" });
		expect(report.result).toContain("500 instead of showing the draft. Do not publish");
	});

	it("leaves the stored content as it was", async () => {
		const id = await post("hello", { body: [text("Published")] });
		await draft(id, { title: "Draft", body: [text("Drafted"), { _type: "poll", _key: "p" }] });
		const before = await dump();
		await call("draft", { collection: "posts", id });
		await call("rich-text", { collection: "posts" });
		expect(await dump()).toBe(before);
	});

	it("explains an unknown entry and an entry without a page", async () => {
		await content.create({ type: "notes", slug: "note", status: "published", data: {} } as never);
		await expect(call("draft", { collection: "posts", id: "nope" })).rejects.toThrow(
			"content_list",
		);
		await expect(call("draft", { collection: "nope", id: "x" })).rejects.toThrow("No collection");
		await expect(call("draft", { collection: "notes", id: "note" })).rejects.toThrow("`page`");
	});
});

describe("rich-text", () => {
	it("lists what the editor offers and the page shows, with the JSON to write", async () => {
		await post("hello", { body: [text("Published")] });
		const report = await call("rich-text", { collection: "posts" });

		const places = ["body", "layout > text > body"];
		const element = (type: string) => report.elements.find((each: Data) => each.type === type);
		expect(element("video")).toMatchObject({
			fields: places,
			example: { _type: "video", asset: { _ref: "<id>", url: url("<storageKey>") } },
		});
		expect(element("file")).toMatchObject({
			fields: places,
			example: { _type: "file", media: "<filename> (<id>)" },
		});
		expect(element("audio")).toMatchObject({
			fields: places,
			example: { _type: "audio", media: "<filename> (<id>)" },
		});
		expect(element("iframe").fields).toEqual(places);
		expect(element("break").fields).toEqual(places);
		expect(report.checked_on).toBe("/posts/hello");
	});

	it("names the page that answered, after the site's redirects", async () => {
		await post("hello", { body: [text("Published")] });
		const report = await call("rich-text", { collection: "posts", page: "/old" });
		expect(report.checked_on).toBe("/posts/hello");
	});

	it("does not offer a field the page shows nothing from", async () => {
		await post("hello", { body: [text("Published")], copy: [text("Published")] });
		const report = await call("rich-text", { collection: "posts" });
		expect(report.fields_not_on_page).toContain("copy");
		expect(report.fields_not_on_page).not.toContain("body");
		const named = [...report.elements, ...report.does_not_show, ...report.not_verified];
		expect(named.flatMap(({ fields }: { fields: string[] }) => fields)).not.toContain("copy");
	});

	it("tells every element of every place apart in four renders", async () => {
		await post("hello", { body: [text("Published")] });
		let renders = 0;
		site.handle = (request) => {
			renders++;
			return visit(request);
		};
		const report = await call("rich-text", { collection: "posts" });
		site.handle = (request) => visit(request);
		expect(renders).toBe(4);
		expect(report.not_verified.map(({ fields }: { fields: string[] }) => fields)).toEqual([
			["layout > forgotten > body"],
			["pictures"],
			["body", "pictures", "layout > text > body"],
		]);
	});

	it("does not take the block added to hold an element for the element", async () => {
		await post("hello", {});
		const report = await call("rich-text", { collection: "posts" });
		expect(report.does_not_show).toContainEqual({
			type: "table",
			fields: ["body", "layout > text > body"],
		});
	});

	it("tells apart what does not show and what it cannot know", async () => {
		await post("hello", { body: [text("Published")] });
		const report = await call("rich-text", { collection: "posts" });

		expect(namesIn(report.does_not_show)).toEqual(["image", "gallery", "table", "code", "buttons"]);
		expect(namesIn(report.elements)).not.toContain("poll");
		// The block without a component says nothing about the elements inside it.
		expect(report.not_verified).toContainEqual(
			expect.objectContaining({ fields: ["layout > forgotten > body"], types: "every element" }),
		);
		// Values that are made up are not tried.
		expect(report.not_verified).toContainEqual(expect.objectContaining({ types: ["map"] }));
	});

	it("verifies nothing without a page to look at", async () => {
		await content.create({ type: "notes", slug: "note", status: "published", data: {} } as never);
		const report = await call("rich-text", { collection: "notes" });
		expect(report.checked_on).toBeNull();
		expect(report.elements.every(({ fields }: { fields: string[] }) => fields.length === 0)).toBe(
			true,
		);
		expect(report.not_verified).toMatchObject([{ fields: ["body"], types: "every element" }]);
	});
});

describe("access", () => {
	it("needs the right to read drafts", () => {
		expect(plugin.routes.draft!.permission).toBe("content:read_drafts");
		expect(plugin.routes["rich-text"]!.permission).toBe("content:read_drafts");
	});

	it("needs a token that may read content", async () => {
		await post("hello", { body: [text("Published")] });
		const input = { collection: "posts", id: "hello" };
		await expect(call("draft", input, ["mcp:tools:page-check"])).rejects.toThrow("content:read");
		await expect(call("rich-text", input, ["mcp:tools"])).rejects.toThrow("content:read");
		const report = await call("draft", input, ["content:read", "mcp:tools:page-check"]);
		expect(report.page).toBe("/posts/hello");
	});

	it("shows no draft to a request from outside, whatever it carries", async () => {
		await post("hello", { body: [text("Secret")] }, "draft");
		const locals = {
			cfContext: { props: { entry: { collection: "posts", id: "hello" }, swaps: [] } },
		};
		expect((await visit(new Request(`${ORIGIN}/posts/hello`), locals)).status).toBe(404);
	});

	it("keeps a page rendered with a draft out of every cache", async () => {
		await post("hello", { body: [text("Secret")] }, "draft");
		const seen: Array<string | null> = [];
		site.handle = async (request) => {
			const response = await visit(request);
			seen.push(response.headers.get("cache-control"));
			return response;
		};
		await call("draft", { collection: "posts", id: "hello" });
		site.handle = (request) => visit(request);
		expect(new Set(seen)).toEqual(new Set(["private, no-store"]));
	});

	it("lists its scope for MCP clients, which ask for nothing else", async () => {
		const request = new Request(`${ORIGIN}/.well-known/oauth-protected-resource`);
		const response = await visit(request, {}, async () =>
			Response.json({ resource: "x", scopes_supported: ["content:read"] }),
		);
		expect(await response.json()).toEqual({
			resource: "x",
			scopes_supported: ["content:read", "mcp:tools:page-check"],
		});
	});

	it("says what the site's configuration lacks", async () => {
		const request = new Request(ORIGIN);
		const input = { collection: "posts", id: "x" };
		await expect(plugin.routes.draft!.handler({ input, request } as never)).rejects.toThrow(
			"pageCheckRenderer()",
		);
		const setup = pageCheckRenderer().hooks["astro:config:setup"]!;
		const integrations = [{ name: "@numoteq/emdash-kit/page-check" }, { name: "emdash" }];
		expect(() => setup({ config: { integrations } } as never)).toThrow("after emdash()");
		expect(pageCheck().id).toBe(plugin.id);
	});
});

const read = (body: string) =>
	readPage(`<html><head><title>T</title></head><body>${body}</body></html>`);

const island = (props: string) =>
	read(`<astro-island client="only" props="${props}"></astro-island>`);

describe("readPage", () => {
	it("reads a page in order, without its menus, scripts and notes for developers", () => {
		const { shown } = read(
			'<nav><a href="/a">A</a></nav><h2>Title<a href="#title">#</a></h2>' +
				'<p>See <a href="/b">the <b>shop</b></a> now</p><p><a href="/c">Alone</a></p>' +
				'<img src="/_image?href=%2Fphoto.jpg&w=100" alt="Photo"><video><source src="/v.mp4"></video>' +
				"<script>var x</script><div data-emdash-missing-block='x'>No component</div>",
		);
		expect(shown).toEqual([
			{ type: "heading", level: 2, text: "Title" },
			{ type: "text", text: "See the shop now" },
			{ type: "link", text: "the shop", href: "/b" },
			{ type: "link", text: "Alone", href: "/c" },
			{ type: "image", src: "/photo.jpg", alt: "Photo" },
			{ type: "video", src: "/v.mp4" },
		]);
	});

	it("tells islands drawn only in the browser apart by what they were given", () => {
		expect(island("a").size).toBe(island("b").size);
		expect(island("a").print).not.toBe(island("b").print);
	});
});
