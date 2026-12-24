// oxlint-disable no-await-in-loop, unicorn/consistent-function-scoping -- a helper belongs to the tests it serves
import { PluginStorageRepository } from "emdash";
import { runMigrations } from "emdash/db";
import { createDialect } from "emdash/db/sqlite";
import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import pkg from "../package.json" with { type: "json" };
import { recordChoices, type SentChoice } from "../src/visitor-choices/client.js";
import { visitorChoices } from "../src/visitor-choices/index.js";
import { createPlugin } from "../src/visitor-choices/plugin.js";
import type { ShownText } from "../src/visitor-choices/text.js";

const level = () => vi.fn<(message: string, data?: unknown) => void>();
const NOW = new Date("2026-12-24T12:00:00.000Z");
const SUBJECT = "sub_111DTM1wQ7";
const SHOWN: ShownText = {
	language: "cs",
	title: "Cookies",
	text: [
		{
			_type: "block",
			markDefs: [{ _key: "a", _type: "link", href: "/ochrana-udaju" }],
			children: [
				{ text: "Měříme </script><b>. ", marks: [] },
				{ text: "Více", marks: ["a", "strong"] },
			],
		},
		{ _type: "block", children: [{ text: "Druhý odstavec" }] },
	],
	dialog: null,
	messages: {
		common: {
			acceptAll: "Přijmout vše",
			rejectAll: "Jen nezbytné",
			customize: "Nastavení",
			save: "Uložit",
		},
		consentManagerDialog: { title: "Nastavení cookies" },
		consentTypes: { marketing: { title: "Marketing", description: "Reklama." } },
	},
	categories: ["marketing"],
	accept: "Souhlasím",
};

/** The page side with the keys the site has right now: a deploy starts it afresh. */
async function textModule(key?: string) {
	vi.resetModules();
	const { env } = await import("./stubs/cloudflare-workers.js");
	env.EMDASH_ENCRYPTION_KEY = key;
	return import("../src/visitor-choices/text.js");
}
const contentOf = (html: string) => JSON.parse(/^<script[^>]*>(.*)<\/script>$/s.exec(html)![1]!);

beforeEach(() => {
	vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("the text of the page", () => {
	it("holds what the visitor reads, in an element the text cannot close", async () => {
		const { visitorChoiceText, textId } = await textModule("key");
		const html = await visitorChoiceText(SHOWN);
		expect(html).toMatch(/^<script type="application\/json" id="visitor-choice-text">/);
		expect(html.match(/<\/script>/g)).toHaveLength(1);
		const signed = contentOf(html);
		expect(JSON.parse(signed.json)).toEqual({
			language: "cs",
			title: "Cookies",
			text: "Měříme </script><b>. Více (/ochrana-udaju)\nDruhý odstavec",
			dialogTitle: "Nastavení cookies",
			dialog: "",
			buttons: {
				accept: "Souhlasím",
				reject: "Jen nezbytné",
				settings: "Nastavení",
				save: "Uložit",
				acceptAll: "Přijmout vše",
			},
			categories: [{ id: "marketing", title: "Marketing", description: "Reklama." }],
		});
		expect(await textId(signed)).toMatch(/^[0-9a-f]{32}$/);
	});

	it("has the same ID on every page and another one in another language", async () => {
		const { visitorChoiceText, textId } = await textModule("key");
		const id = async (shown: ShownText) => textId(contentOf(await visitorChoiceText(shown)));
		expect(await id(SHOWN)).toBe(await id({ ...SHOWN }));
		expect(await id({ ...SHOWN, language: "en" })).not.toBe(await id(SHOWN));
	});

	it("is refused when changed, unsigned or signed for something else", async () => {
		const { visitorChoiceText, textId } = await textModule("key");
		const signed = contentOf(await visitorChoiceText(SHOWN));
		expect(await textId({ ...signed, json: signed.json.replace("Souhlasím", "Ne") })).toBeNull();
		expect(await textId({ ...signed, signature: "" })).toBeNull();
		expect(await textId({ ...signed, signature: "not hex" })).toBeNull();
		const other = await textModule("another-key");
		expect(await other.textId(signed)).toBeNull();
	});

	it("is still accepted from a cached page after the key was rotated", async () => {
		const before = await textModule("old");
		const signed = contentOf(await before.visitorChoiceText(SHOWN));
		const id = await before.textId(signed);
		const after = await textModule("new,old");
		expect(await after.textId(signed)).toBe(id);
		const signedAfter = contentOf(await after.visitorChoiceText(SHOWN));
		expect(signedAfter.signature).not.toBe(signed.signature);
		expect(await after.textId(signedAfter)).toBe(id);
	});

	it("is left out without a key, and the page goes on", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { visitorChoiceText, textId } = await textModule(undefined);
		expect(await visitorChoiceText(SHOWN)).toBe("");
		expect(await textId({ json: "{}", signature: "00" })).toBeNull();
		expect(error).toHaveBeenCalledOnce();
	});

	it.each([
		["wording it cannot read", { ...SHOWN, messages: undefined }],
		["a text too long to send", { ...SHOWN, title: "x".repeat(12_000) }],
		["blocks of another shape", { ...SHOWN, text: [null] }],
	])("is left out with %s, and the page goes on", async (_, shown) => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { visitorChoiceText } = await textModule("key");
		expect(await visitorChoiceText(shown as ShownText)).toBe("");
		expect(error).toHaveBeenCalledOnce();
	});
});

describe("the plugin", () => {
	let db: Kysely<any>;
	const plugin = createPlugin();
	const log = { info: level(), warn: level(), error: level(), debug: level() };
	const storage = () => {
		const of = (name: "choices" | "texts") =>
			new PluginStorageRepository(db, plugin.id, name, plugin.storage[name].indexes);
		return { choices: of("choices"), texts: of("texts") };
	};
	const request = new Request("https://site.test/_emdash/api/plugins/visitor-choices/add");
	const call = (route: "add" | "admin", input: unknown): Promise<any> =>
		plugin.routes[route]!.handler({ input, request, storage: storage(), log } as never) as never;
	/** The request as EmDash passes it on: checked against the route's schema. */
	const add = async (choice: Partial<SentChoice>) =>
		call(
			"add",
			(plugin.routes.add!.input as { parse(value: unknown): unknown }).parse({
				subject: SUBJECT,
				givenAt: NOW.getTime(),
				action: "all",
				surface: "banner",
				choice: { measurement: true, marketing: true },
				...choice,
			}),
		);
	const rows = async (collection: string) =>
		(
			await db
				.selectFrom("_plugin_storage")
				.selectAll()
				.where("collection", "=", collection)
				.orderBy("id")
				.execute()
		).map(({ id, data }) => Object.assign(JSON.parse(data), { id }));
	const table = async (subject = SUBJECT) => {
		const { blocks } = await call("admin", { type: "form_submit", values: { subject } });
		return blocks.find(({ type }: { type: string }) => type === "table").rows;
	};

	beforeEach(async () => {
		vi.clearAllMocks();
		db = new Kysely<any>({ dialect: createDialect({ url: ":memory:" } as never) });
		await runMigrations(db);
	});

	it("is described for the integration, with the site's labels", () => {
		expect(visitorChoices({ labels: { page: "Volby cookies" } })).toEqual({
			id: "visitor-choices",
			version: pkg.version,
			format: "native",
			entrypoint: "@numoteq/emdash-kit/visitor-choices/plugin",
			adminPages: [{ path: "/", label: "Volby cookies", icon: "list" }],
			options: { page: "Volby cookies" },
		});
		expect(createPlugin({ page: "Volby cookies" }).admin.pages).toEqual([
			{ path: "/", label: "Volby cookies", icon: "list" },
		]);
	});

	it("opens the admin page to administrators only and the endpoint to everybody", () => {
		expect(plugin.routes.admin).toMatchObject({ permission: "plugins:manage" });
		expect(plugin.routes.admin!.public).toBeFalsy();
		expect(plugin.routes.add).toMatchObject({ public: true, methods: ["POST"] });
	});

	it("stores a choice with its text, and nothing about the person", async () => {
		// The plugin's own module instance, whose key is the stub's.
		const { visitorChoiceText } = await textModule("test-key");
		const text = contentOf(await visitorChoiceText(SHOWN));
		await add({ text, givenAt: NOW.getTime() - 1500 });
		const [stored] = await rows("choices");
		expect(stored).toEqual({
			id: `${SUBJECT}:${NOW.getTime() - 1500}`,
			subject: SUBJECT,
			givenAt: "2026-12-24T11:59:58.500Z",
			recordedAt: NOW.toISOString(),
			action: "accept",
			surface: "banner",
			choice: { measurement: true, marketing: true },
			text: expect.stringMatching(/^[0-9a-f]{32}$/),
			site: "site.test",
		});
		expect(await rows("texts")).toEqual([
			{ id: stored!.text, firstSeen: NOW.toISOString(), shown: JSON.parse(text.json) },
		]);
	});

	it("stores a choice without a text the site did not sign", async () => {
		await add({ text: { json: '{"text":"forged"}', signature: "00".repeat(32) } });
		expect(await rows("choices")).toMatchObject([{ text: null }]);
		expect(await rows("texts")).toEqual([]);
	});

	it("never changes a record", async () => {
		await add({});
		vi.setSystemTime(NOW.getTime() + 60_000);
		await add({ action: "necessary", choice: { measurement: false } });
		expect(await rows("choices")).toMatchObject([
			{ action: "accept", recordedAt: NOW.toISOString(), choice: { measurement: true } },
		]);
	});

	it("takes a choice from a browser whose clock is wrong, and words c15t may add", async () => {
		await add({ givenAt: Date.UTC(2031, 0, 1), surface: "widget", action: "constructor" });
		expect(await rows("choices")).toMatchObject([
			{ givenAt: "2031-01-01T00:00:00.000Z", surface: "widget", action: "constructor" },
		]);
	});

	it.each([
		{ subject: "me@example.com" },
		{ subject: `sub_${"1".repeat(61)}` },
		{ givenAt: -1 },
		{ givenAt: 9e15 },
		{ choice: Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`c${index}`, true])) },
		{ choice: { marketing: "yes" } as never },
		{ text: { json: "x".repeat(12_001), signature: "" } },
	])("refuses %o", async (choice) => {
		await expect(add(choice)).rejects.toThrow("");
		expect(await rows("choices")).toEqual([]);
	});

	it("tells a withdrawal by the order of the choices, not of their arrival", async () => {
		const at = NOW.getTime();
		// All within a second, the last one first.
		await add({ givenAt: at + 900, action: "necessary", choice: { measurement: false } });
		await add({ givenAt: at, action: "all", choice: { measurement: true, marketing: true } });
		await add({
			givenAt: at + 1,
			action: "custom",
			choice: { measurement: true, marketing: false },
		});
		await add({ subject: "sub_another", givenAt: at + 500, choice: { measurement: true } });
		expect(await table()).toMatchObject([
			{ action: "reject", withdrawn: "measurement" },
			{ action: "custom", withdrawn: "marketing", choice: "measurement: ✓, marketing: ✗" },
			{ action: "accept", withdrawn: "" },
		]);
	});

	it("deletes every record of one visitor, however many, and no other", async () => {
		await Promise.all(
			Array.from({ length: 230 }, (_, index) => add({ givenAt: NOW.getTime() + index })),
		);
		await add({ subject: "sub_another" });
		const answer = await call("admin", {
			type: "block_action",
			action_id: "delete",
			value: SUBJECT,
		});
		expect(answer.toast.message).toBe("Deleted records: 230");
		expect(await rows("choices")).toMatchObject([{ subject: "sub_another" }]);
	});

	it("shows only the form until an ID is given", async () => {
		await add({});
		const { blocks } = await call("admin", { type: "page_load", page: "/" });
		expect(blocks.map(({ type }: { type: string }) => type)).toEqual(["header", "form"]);
		expect(await table("sub_nobody")).toEqual([]);
	});

	describe("the daily job", () => {
		const run = () => plugin.hooks.cron!.handler({} as never, { storage: storage(), log } as never);
		const record = async (count: number, recordedAt: string) => {
			const { choices } = storage();
			for (let start = 0; start < count; start += 50) {
				await choices.putMany(
					Array.from({ length: Math.min(50, count - start) }, (_, index) => ({
						id: `${recordedAt}:${start + index}`,
						data: { subject: SUBJECT, givenAt: recordedAt, recordedAt, choice: {} },
					})),
				);
			}
		};

		it("is scheduled once a day when the plugin is activated", async () => {
			const schedule = vi.fn<(name: string, options: object) => Promise<void>>();
			await plugin.hooks["plugin:activate"]!.handler({} as never, { cron: { schedule } } as never);
			expect(schedule).toHaveBeenCalledExactlyOnceWith("purge", { schedule: "17 3 * * *" });
		});

		it("deletes a record four years after the server stored it", async () => {
			await record(1, "2022-12-23T23:59:59.999Z");
			await record(1, "2022-12-24T00:00:00.000Z");
			await run();
			expect(await rows("choices")).toMatchObject([{ recordedAt: "2022-12-24T00:00:00.000Z" }]);
			expect(log.info).toHaveBeenCalledExactlyOnceWith(
				"Deleted 1 cookie choices past their retention",
			);
		});

		it("stops at ten thousand rows and leaves the rest to the next run", async () => {
			await record(10_150, "2020-01-01T00:00:00.000Z");
			await run();
			expect(await rows("choices")).toHaveLength(150);
			expect(log.warn).toHaveBeenCalledOnce();
			await run();
			expect(await rows("choices")).toEqual([]);
			expect(log.warn).toHaveBeenCalledOnce();
		}, 60_000);
	});
});

describe("the browser", () => {
	const consent = (value: boolean, confirmedAt: number) => ({
		subject: { subjectId: SUBJECT },
		explicitChoice: {
			categories: { measurement: { value, confirmedAt }, marketing: { value, confirmedAt } },
		},
	});
	const recorded = (actionAt: number, value = true) => ({
		snapshot: consent(value, actionAt),
		actionAt,
		consentAction: value ? "all" : "necessary",
		uiSource: "banner",
	});
	const at = NOW.getTime();
	const entry = (time: number) => `visitor-choices:${SUBJECT}:${time}`;

	let items: Record<string, string>;
	let load: (() => void) | undefined;
	const server = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
	const sent = (): SentChoice[] =>
		server.mock.calls.map(([, { body }]) => JSON.parse(body as string));
	const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

	/** A page with this code, whose browser holds `items`. */
	function page(current?: ReturnType<typeof consent>, text: string | null = null) {
		load = undefined;
		vi.stubGlobal("window", globalThis);
		vi.stubGlobal("addEventListener", (_: string, listener: () => void) => (load = listener));
		vi.stubGlobal("document", {
			readyState: "loading",
			getElementById: () => (text === null ? null : { textContent: text }),
		});
		const callbacks = recordChoices(() => ({
			getConsent: () => current ?? { subject: null, explicitChoice: null },
		}));
		return {
			...callbacks,
			loaded: async () => {
				load!();
				await settled();
			},
		};
	}

	beforeEach(() => {
		items = {};
		// Methods outside the entries, as a browser's Storage has them.
		const methods = {
			getItem: (key: string) => items[key] ?? null,
			setItem: (key: string, value: string) => void (items[key] = value),
			removeItem: (key: string) => void delete items[key],
		};
		vi.stubGlobal(
			"localStorage",
			new Proxy(methods, {
				ownKeys: () => Object.keys(items),
				getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
			}),
		);
		vi.stubGlobal("fetch", server);
		server.mockReset();
		server.mockImplementation(async () => new Response("{}"));
	});

	it("sends a choice at once, with the text shown, and forgets it when stored", async () => {
		const signed = { json: "{}", signature: "00" };
		page(undefined, JSON.stringify(signed)).onChoiceRecorded(recorded(at));
		// Kept before c15t goes on: it may reload the page right after.
		expect(Object.keys(items)).toContain(entry(at));
		await settled();
		expect(server).toHaveBeenCalledExactlyOnceWith(
			"/_emdash/api/plugins/visitor-choices/add",
			expect.objectContaining({ method: "POST", keepalive: true }),
		);
		expect(sent()).toEqual([
			{
				subject: SUBJECT,
				givenAt: at,
				action: "all",
				surface: "banner",
				choice: { measurement: true, marketing: true },
				text: signed,
			},
		]);
		expect(items).toEqual({ "visitor-choices": String(at) });
	});

	it("reads every answer, so that the browser does not keep the request open", async () => {
		const answers = [200, 400, 503].map((status) => new Response("{}", { status }));
		for (const answer of answers) {
			server.mockResolvedValueOnce(answer);
			page(undefined).onChoiceRecorded(recorded(at));
		}
		await settled();
		expect(answers.map(({ bodyUsed }) => bodyUsed)).toEqual([true, true, true]);
	});

	it("sends it again on the next pages until the server has it", async () => {
		server.mockRejectedValueOnce(new TypeError("Failed to fetch"));
		page().onChoiceRecorded(recorded(at));
		await settled();
		server.mockResolvedValueOnce(new Response("", { status: 503 }));
		await page(consent(true, at)).loaded();
		expect(Object.keys(items)).toContain(entry(at));
		await page(consent(true, at)).loaded();
		expect(Object.keys(items)).toEqual(["visitor-choices"]);
		expect(new Set(sent().map(({ action }) => action))).toEqual(new Set(["all"]));
		await page(consent(true, at)).loaded();
		expect(server).toHaveBeenCalledTimes(3);
	});

	it("asks a server that is down once a page, not once a choice", async () => {
		server.mockRejectedValue(new TypeError("Failed to fetch"));
		const { onChoiceRecorded } = page();
		for (const time of [at, at + 1, at + 2]) onChoiceRecorded(recorded(time));
		await settled();
		server.mockClear();
		await page().loaded();
		expect(server).toHaveBeenCalledOnce();
	});

	it("loses no choice made in two tabs, nor two within a second", async () => {
		server.mockRejectedValue(new TypeError("Failed to fetch"));
		const [first, second] = [page(), page()];
		first.onChoiceRecorded(recorded(at));
		second.onChoiceRecorded(recorded(at + 1, false));
		first.onChoiceRecorded(recorded(at + 400));
		await settled();
		server.mockReset();
		server.mockImplementation(async () => new Response("{}"));
		await page(consent(true, at + 400)).loaded();
		expect(sent().map(({ givenAt }) => givenAt)).toEqual([at, at + 1, at + 400]);
		expect(Object.keys(items)).toEqual(["visitor-choices"]);
	});

	it.each([1, 100])("hands over a choice from %i days before the records once", async (days) => {
		const givenAt = at - days * 86_400_000;
		const before = consent(true, givenAt);
		await page(before).loaded();
		await page(before).loaded();
		expect(sent()).toEqual([
			{
				subject: SUBJECT,
				givenAt,
				action: "earlier",
				surface: "none",
				choice: { measurement: true, marketing: true },
			},
		]);
	});

	it("sends nothing for a visitor who has not chosen", async () => {
		await page().loaded();
		expect(server).not.toHaveBeenCalled();
		expect(items).toEqual({});
	});

	it("drops a choice the server refuses and one it could not send for a month", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		server.mockResolvedValueOnce(new Response("", { status: 400 }));
		page().onChoiceRecorded(recorded(at));
		await settled();
		expect(error).toHaveBeenCalledOnce();
		const month = 31 * 86_400_000;
		items[entry(1)] = JSON.stringify({ subject: SUBJECT, givenAt: 1, keptAt: at - month });
		items[entry(2)] = "{broken";
		await page().loaded();
		expect(server).toHaveBeenCalledOnce();
		expect(Object.keys(items)).toEqual(["visitor-choices"]);
	});

	it("records a choice without its text when the page has a broken one", async () => {
		page(undefined, "{broken").onChoiceRecorded(recorded(at));
		await settled();
		expect(sent()).toHaveLength(1);
		expect(sent()[0]).not.toHaveProperty("text");
	});

	it("still sends a choice once when storage is blocked, and stays quiet on the pages", async () => {
		const blocked = () => {
			throw new DOMException("The operation is insecure", "SecurityError");
		};
		Object.defineProperty(globalThis, "localStorage", { configurable: true, get: blocked });
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { onChoiceRecorded, loaded } = page(consent(true, at));
		await loaded();
		expect(server).not.toHaveBeenCalled();
		onChoiceRecorded(recorded(at));
		await settled();
		expect(sent()).toHaveLength(1);
		expect(error).not.toHaveBeenCalled();
	});

	it("never throws into c15t and never waits for the server", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		server.mockReturnValue(new Promise(() => undefined));
		const { onChoiceRecorded } = page();
		expect(onChoiceRecorded(recorded(at))).toBeUndefined();
		expect(onChoiceRecorded(undefined as never)).toBeUndefined();
		expect(onChoiceRecorded({ ...recorded(at), snapshot: {} as never })).toBeUndefined();
		server.mockImplementation(() => {
			throw new Error("fetch is not what it was");
		});
		expect(onChoiceRecorded(recorded(at + 1))).toBeUndefined();
		await settled();
		expect(error).toHaveBeenCalledTimes(3);
	});

	it("does nothing on the server", () => {
		vi.unstubAllGlobals();
		expect(() => recordChoices(() => null)).not.toThrow();
	});
});
