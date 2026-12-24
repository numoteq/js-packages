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
	break: () => "<hr>",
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
	let { title, body, layout } = row;
	if (inPreview && row.draft_revision_id) {
		const { data } = await db
			.selectFrom("revisions")
			.select("data")
			.where("id", "=", row.draft_revision_id)
			.executeTakeFirstOrThrow();
		({ title, body, layout } = JSON.parse(data));
	}
	const blocks = ((parse(layout) ?? []) as Data[])
		.map((block) => (block._type === "text" ? `<section>${richText(block.body)}</section>` : ""))
		.join("");
	return new Response(
		`<html><head><meta name="description" content='${JSON.stringify(body)}'></head>` +
			`<body><nav>Menu</nav><main><h1>${title}</h1>${richText(parse(body))}${blocks}</main></body></html>`,
		{ headers: { "content-type": "text/html", "cache-control": "public, max-age=60" } },
	);
}

const answer = (request: Request) => {
	const { pathname } = new URL(request.url);
	return pathname === "/old"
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
	"file-block": { portableTextBlocks: [{ type: "file", label: "File" }] },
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
	await schema.createCollection({ slug: "posts", label: "Posts", urlPattern: "/posts/{slug}" });
	await schema.createField("posts", { slug: "title", label: "Title", type: "string" });
	await schema.createField("posts", { slug: "body", label: "Body", type: "portableText" });
	await schema.createField("posts", {
		slug: "layout",
		label: "Layout",
		type: "blocks",
		validation: { allowedTypes: ["text", "forgotten"] },
	});
	await schema.createCollection({ slug: "notes", label: "Notes" });
	await schema.createField("notes", { slug: "body", label: "Body", type: "portableText" });
	await db
		.insertInto("media")
		.values(
			["mp4", "pdf"].map((extension) => ({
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
			body: [text("Section", { style: "h2" }), text("Drafted"), video, youtube, file],
		});

		const report = await call("draft", { collection: "posts", id: "hello" });
		expect(report).toMatchObject({
			page: "/posts/hello",
			showing: "draft",
			result: "All 5 stored elements show on the page.",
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
		expect(report.does_not_show).toMatchObject([{ where: "body[0]" }]);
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
		expect(element("iframe").fields).toEqual(places);
		expect(element("break").fields).toEqual(places);
		expect(report.checked_on).toBe("/posts/hello");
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

		expect(namesIn(report.does_not_show)).toEqual([
			"image",
			"gallery",
			"table",
			"code",
			"buttons",
			"htmlBlock",
		]);
		expect(namesIn(report.elements)).not.toContain("poll");
		// The block without a component says nothing about the elements inside it.
		expect(report.not_verified).toContainEqual(
			expect.objectContaining({ fields: ["layout > forgotten > body"], types: "every element" }),
		);
		// A made-up value may rightly show nothing.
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
