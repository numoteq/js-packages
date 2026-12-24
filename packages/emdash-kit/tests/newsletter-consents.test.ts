// oxlint-disable no-await-in-loop -- one database, one query at a time
import { format } from "node:util";

import { SchemaRegistry } from "emdash";
import { runMigrations } from "emdash/db";
import { createDialect } from "emdash/db/sqlite";
import { Kysely } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { storeNewsletterConsent } from "../src/newsletter-consents.js";
import { database } from "./stubs/emdash-runtime.js";

const NOW = "2026-12-24T21:00:00.000Z";
const consent = {
	submissionId: "01MAMSEV0101FPQX47C853V5D9",
	email: "person@example.com",
	form: "contact",
	shown: { wording: "Send me news. I can unsubscribe at any time.", page: "/contact" },
};

let db: Kysely<any>;
const logged = vi.spyOn(console, "error");
const stored = () => db.selectFrom("ec_newsletter_consents").selectAll().execute();

beforeEach(async () => {
	vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
	logged.mockImplementation(() => {});
	db = new Kysely<any>({ dialect: createDialect({ url: ":memory:" } as never) });
	database.db = db as never;
	await runMigrations(db);
	const schema = new SchemaRegistry(db);
	const slug = "newsletter_consents";
	await schema.createCollection({ slug, label: "Consents", supports: [] });
	for (const [field, type] of [
		["email", "string"],
		["wording", "text"],
		["given_at", "datetime"],
		["form", "string"],
		["page", "string"],
	] as const) {
		await schema.createField(slug, { slug: field, label: field, type, required: true });
	}
});

afterEach(() => {
	vi.useRealTimers();
	logged.mockReset();
});

it("stores who agreed to which words, when and where", async () => {
	await expect(storeNewsletterConsent(consent)).resolves.toBe(true);
	const [entry, ...others] = await stored();
	expect(others).toEqual([]);
	expect(entry).toMatchObject({
		slug: consent.submissionId.toLowerCase(),
		status: "published",
		email: consent.email,
		...consent.shown,
		given_at: NOW,
		form: "contact",
	});
	expect(logged).not.toHaveBeenCalled();
});

it("keeps the first record of a repeated submission and logs nothing", async () => {
	await storeNewsletterConsent(consent);
	const shown = { ...consent.shown, wording: "Other words" };
	await expect(storeNewsletterConsent({ ...consent, shown })).resolves.toBe(true);
	expect(await stored()).toMatchObject([{ wording: consent.shown.wording }]);
	expect(logged).not.toHaveBeenCalled();
});

it.each([
	["no wording", async () => {}, /^NO_WORDING$/],
	[
		"no collection",
		() => new SchemaRegistry(db).deleteCollection("newsletter_consents", { force: true }),
		/^\w+$/,
	],
	["no database", () => db.destroy(), /^\w+$/],
])("goes on with %s and logs it without the address", async (what, breakIt, reason) => {
	await breakIt();
	const shown = what === "no wording" ? undefined : consent.shown;
	await expect(storeNewsletterConsent({ ...consent, shown })).resolves.toBe(false);
	// EmDash logs an error of the database on its own as well.
	const lines = logged.mock.calls.map((line) => format(...line));
	expect(lines.join("\n")).not.toContain(consent.email);
	expect(JSON.parse(lines.at(-1)!)).toEqual({
		message: "newsletter_consent_not_stored",
		form: "contact",
		submissionId: consent.submissionId,
		reason: expect.stringMatching(reason),
	});
});
