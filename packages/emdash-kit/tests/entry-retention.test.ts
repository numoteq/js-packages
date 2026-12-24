// oxlint-disable no-await-in-loop -- one database, one query at a time
import { ContentRepository, RevisionRepository, SchemaRegistry } from "emdash";
import { runMigrations } from "emdash/db";
import { createDialect } from "emdash/db/sqlite";
import { Kysely, sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import pkg from "../package.json" with { type: "json" };
import { entryRetention, type EntryRetentionOptions } from "../src/entry-retention/index.js";
import { createPlugin, MAX_ENTRIES } from "../src/entry-retention/plugin.js";
import { monthsBefore } from "../src/internal/period.js";
import { database } from "./stubs/emdash-runtime.js";

const NOW = new Date("2026-12-24T03:37:00.000Z");
/** In everything a person sent, so that a dump of the database shows what is left of them. */
const OLD = "old-person@example.com";
const YOUNG = "young-person@example.com";

let db: Kysely<any>;
let content: ContentRepository;
let queries = 0;
const level = () => vi.fn<(message: string, data?: unknown) => void>();
const log = { info: level(), warn: level(), error: level(), debug: level() };

async function message(email: string, createdAt: string, collection = "messages") {
	const { id } = await content.create({
		type: collection,
		slug: null,
		status: "published",
		data: { title: `Message from ${email}`, body: email },
	} as never);
	await db
		.updateTable(`ec_${collection}`)
		.set({ created_at: createdAt })
		.where("id", "=", id)
		.execute();
	return id;
}

const run = (months = 24, collections = ["messages"]) =>
	createPlugin({ collections, months }).hooks.cron!.handler({} as never, { log } as never);

/** The tables that hold a text anywhere. */
async function tablesWith(text: string): Promise<string[]> {
	const { rows } = await sql<{
		name: string;
	}>`SELECT name FROM sqlite_master WHERE type = 'table'`.execute(db);
	const dumps = await Promise.all(
		rows.map(async ({ name }) => ({
			name,
			dump: JSON.stringify(await db.selectFrom(name).selectAll().execute()),
		})),
	);
	return dumps.filter(({ dump }) => dump.includes(text)).map(({ name }) => name);
}
const ids = async (collection = "messages") =>
	(await db.selectFrom(`ec_${collection}`).select("id").execute()).map(({ id }) => id);

beforeEach(async () => {
	vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
	db = new Kysely<any>({
		dialect: createDialect({ url: ":memory:" } as never),
		log: () => void queries++,
	});
	database.db = db as never;
	await runMigrations(db);
	const schema = new SchemaRegistry(db);
	for (const slug of ["messages", "consents"]) {
		await schema.createCollection({ slug, label: slug, supports: ["revisions"] });
		await schema.createField(slug, { slug: "title", label: "Title", type: "string" });
		await schema.createField(slug, { slug: "body", label: "Body", type: "text" });
	}
	content = new ContentRepository(db);
});

afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe("the descriptor", () => {
	it("names the plugin's module and carries the options", () => {
		expect(entryRetention({ collections: ["messages", "messages"], months: 24 })).toEqual({
			id: "entry-retention",
			version: pkg.version,
			format: "native",
			entrypoint: "@numoteq/emdash-kit/entry-retention/plugin",
			options: { months: { messages: 24 } },
		});
	});

	it("takes a period of its own for each collection", () => {
		const months = { messages: 24, ebook_leads: 36 };
		const { options } = entryRetention({ months });
		expect(options).toEqual({ months });
		expect(createPlugin(options!).description).toBe(
			"Deletes old entries for good: messages after 24 months, ebook_leads after 36 months",
		);
	});

	it.each<EntryRetentionOptions>([
		{ collections: [], months: 24 },
		{ collections: ["messages; DROP TABLE users"], months: 24 },
		{ collections: ["messages"], months: 0 },
		{ collections: ["messages"], months: -24 },
		{ collections: ["messages"], months: Number.NaN },
		{ collections: ["messages"], months: 1.5 },
		{ collections: ["messages"], months: undefined as never },
		{ collections: undefined as never, months: 24 },
		{ collections: undefined as never, months: null as never },
		{ months: {} },
		{ months: { messages: 24, consents: 0 } },
		{ months: { messages: "24" as never } },
		{ months: { "messages; DROP TABLE users": 24 } },
		{ collections: ["messages"] as never, months: { messages: 24 } },
	])("fails the build rather than guess: %o", (options) => {
		expect(() => entryRetention(options)).toThrow("entryRetention()");
		expect(() => createPlugin(options)).toThrow("entryRetention()");
	});
});

describe("the period", () => {
	it.each([
		["2026-12-24T03:37:00.000Z", 24, "2024-12-24"],
		["2026-03-31T00:00:00.000Z", 1, "2026-02-28"],
		["2028-02-29T00:00:00.000Z", 12, "2027-02-28"],
		["2026-01-15T00:00:00.000Z", 48, "2022-01-15"],
	])("%s minus %i months is %s", (now, months, day) => {
		expect(monthsBefore(new Date(now), months)).toBe(day);
	});
});

describe("the daily job", () => {
	it("is scheduled once a day when the plugin is activated", async () => {
		const schedule = vi.fn<(name: string, options: object) => Promise<void>>();
		await createPlugin({ collections: ["messages"], months: 24 }).hooks["plugin:activate"]!.handler(
			{} as never,
			{ cron: { schedule } } as never,
		);
		expect(schedule).toHaveBeenCalledExactlyOnceWith("delete", { schedule: "37 3 * * *" });
	});

	it("leaves nothing of an old entry in any table and keeps a younger one", async () => {
		const old = await message(OLD, "2024-12-23T23:59:59.000Z");
		const young = await message(YOUNG, "2024-12-24T00:00:00.000Z");
		const revisions = new RevisionRepository(db);
		for (const [entryId, email] of [
			[old, OLD],
			[young, YOUNG],
		] as const) {
			await revisions.create({ collection: "messages", entryId, data: { title: email } });
			await db
				.insertInto("_emdash_media_usage_sources")
				.values({
					source_key: `content:${entryId}`,
					source_type: "content",
					collection_slug: "messages",
					content_id: entryId,
					source_variant: "live",
					content_title: `Message from ${email}`,
					current_generation: "1",
				})
				.execute();
			await db
				.insertInto("_emdash_media_usage")
				.values({
					id: `usage-${email}`,
					source_key: `content:${entryId}`,
					generation: "1",
					field_slug: "body",
					field_path: "body",
					reference_type: "image",
					provider_asset_id: "x",
				})
				.execute();
		}
		expect(await tablesWith(OLD)).toEqual(
			expect.arrayContaining([
				"ec_messages",
				"revisions",
				"_emdash_media_usage_sources",
				"_emdash_media_usage",
			]),
		);
		const before = await tablesWith(YOUNG);

		await run();

		expect(await tablesWith(OLD)).toEqual([]);
		expect(await tablesWith(old)).toEqual([]);
		expect(await ids()).toEqual([young]);
		expect(await tablesWith(YOUNG)).toEqual(before);
		expect(log.info.mock.calls).toEqual([
			['Deleted 1 entry of "messages" created before 2024-12-24'],
		]);
	});

	it("takes the time SQLite writes by its day as well", async () => {
		await message(OLD, "2024-12-23 23:59:59");
		const young = await message(YOUNG, "2024-12-24 00:00:00");
		await run();
		expect(await ids()).toEqual([young]);
	});

	it("deletes what is in the trash by its creation, not by its deletion", async () => {
		const old = await message(OLD, "2024-01-01T00:00:00.000Z");
		const young = await message(YOUNG, "2026-01-01T00:00:00.000Z");
		await content.delete("messages", old);
		await content.delete("messages", young);
		await run();
		expect(await ids()).toEqual([young]);
	});

	it("keeps each collection for its own period", async () => {
		for (const collection of ["messages", "consents"]) {
			await message(OLD, "2024-06-01T00:00:00.000Z", collection);
		}
		await createPlugin({ months: { messages: 24, consents: 36 } }).hooks.cron!.handler(
			{} as never,
			{ log } as never,
		);
		expect(await ids()).toEqual([]);
		expect(await ids("consents")).toHaveLength(1);
	});

	it("never touches a collection that is not listed", async () => {
		const consent = await message(OLD, "2020-01-01T00:00:00.000Z", "consents");
		await run();
		expect(await ids("consents")).toEqual([consent]);
	});

	it("refuses a collection that does not exist, loudly, and goes on with the others", async () => {
		await message(OLD, "2020-01-01T00:00:00.000Z");
		await run(24, ["mesages", "messages"]);
		expect(log.error).toHaveBeenCalledExactlyOnceWith(
			expect.stringContaining('The collection "mesages" does not exist'),
		);
		expect(await ids()).toEqual([]);
	});

	it("deletes in batches and says that more is due", async () => {
		for (let count = 0; count < MAX_ENTRIES + 5; count++) {
			await message(OLD, "2020-01-01T00:00:00.000Z");
		}
		await run();
		expect(await ids()).toHaveLength(5);
		expect(log.warn).toHaveBeenCalledWith(
			'More entries of "messages" are due; the next run goes on',
		);
		log.warn.mockClear();
		await run();
		expect(await ids()).toEqual([]);
		expect(log.warn).not.toHaveBeenCalled();
	});

	it("clears the revisions a deletion that failed halfway left without an entry", async () => {
		const revision = await new RevisionRepository(db).create({
			collection: "messages",
			entryId: "gone",
			data: { title: OLD },
		});
		await run();
		// It may belong to an entry that is being created.
		expect(await tablesWith(OLD)).toEqual(["revisions"]);
		await db
			.updateTable("revisions")
			.set({ created_at: "2026-12-22 10:00:00" })
			.where("id", "=", revision.id)
			.execute();
		await run();
		expect(await tablesWith(OLD)).toEqual([]);
	});

	it("goes on with the other collections when one fails", async () => {
		await message(OLD, "2020-01-01T00:00:00.000Z");
		await sql`DROP TABLE ec_consents`.execute(db);
		await run(24, ["consents", "messages"]);
		expect(log.error).toHaveBeenCalledExactlyOnceWith(
			'Deleting old entries of "consents" failed',
			expect.any(Error),
		);
		expect(await ids()).toEqual([]);
	});

	it("logs nothing personal", async () => {
		await message(OLD, "2020-01-01T00:00:00.000Z");
		await run(24, ["messages", "nothing"]);
		const lines = Object.values(log).flatMap(({ mock }) => mock.calls);
		expect(lines).not.toHaveLength(0);
		expect(JSON.stringify(lines)).not.toContain("example.com");
	});

	it("sends D1 few enough queries for one run of a Worker", async () => {
		await message(OLD, "2020-01-01T00:00:00.000Z");
		await message(OLD, "2020-01-01T00:00:00.000Z");
		queries = 0;
		await run();
		const two = queries;
		await message(OLD, "2020-01-01T00:00:00.000Z");
		queries = 0;
		await run();
		const perEntry = two - queries;
		expect(perEntry).toBeGreaterThan(5);
		expect(perEntry * MAX_ENTRIES).toBeLessThan(5000);
	});
});
