import {
	ContentRepository,
	definePlugin,
	handleContentPermanentDelete,
	SchemaRegistry,
} from "emdash";
import type { PluginContext } from "emdash";
import { getDb } from "emdash/runtime";
import type { Kysely } from "kysely";

import { monthsBefore } from "../internal/period.js";
import { checked, PLUGIN, type EntryRetentionOptions } from "./index.js";

/** EmDash's database, with the tables of collections, which its types cannot name. */
// oxlint-disable-next-line typescript/no-explicit-any -- as above
type AnyTables = Kysely<any>;

/**
 * The most entries of a collection one run deletes. Each takes about 20 queries, and one run of a
 * Worker may send D1 10,000 of them.
 */
export const MAX_ENTRIES = 150;

const tableOf = (collection: string) => `ec_${collection}`;
const counted = (count: number) => `${count} ${count === 1 ? "entry" : "entries"}`;

/**
 * Deletes what entries that no longer exist left behind and what quotes them: revisions, and the
 * titles in the index of media usage, which EmDash itself does not clear outside its admin. D1 has
 * no transactions, so a deletion that failed halfway leaves such rows too, with no entry to find
 * them by.
 */
async function sweep(db: AnyTables, collection: string, now: Date) {
	const entries = db.selectFrom(tableOf(collection)).select("id");
	// Not the revision of an entry that is being created right now.
	const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
	await db
		.deleteFrom("revisions")
		.where("collection", "=", collection)
		.where("created_at", "<", yesterday)
		.where("entry_id", "not in", entries)
		.execute();
	const sources = db
		.selectFrom("_emdash_media_usage_sources")
		.select("source_key")
		.where("source_type", "=", "content")
		.where("collection_slug", "=", collection)
		.where("content_id", "not in", entries);
	await db.deleteFrom("_emdash_media_usage").where("source_key", "in", sources).execute();
	await db.deleteFrom("_emdash_media_usage_sources").where("source_key", "in", sources).execute();
}

/** Deletes the entries of one collection created before a day, those in the trash included. */
async function deleteOld(ctx: PluginContext, collection: string, before: string, now: Date) {
	const db = await getDb();
	if (!(await new SchemaRegistry(db).getCollection(collection))) {
		ctx.log.error(
			`The collection "${collection}" does not exist, so nothing was deleted from it. Correct its name in entryRetention()`,
		);
		return;
	}
	const tables = db as unknown as AnyTables;
	const old: Array<{ id: string }> = await tables
		.selectFrom(tableOf(collection))
		.select("id")
		.where("created_at", "<", before)
		.orderBy("created_at")
		.limit(MAX_ENTRIES + 1)
		.execute();
	const content = new ContentRepository(db);
	let deleted = 0;
	const due = old.slice(0, MAX_ENTRIES);
	for (const { id } of due) {
		// EmDash deletes for good only what is in the trash. An entry a failed run left there is still
		// old, so the next run finishes it.
		// oxlint-disable-next-line no-await-in-loop -- D1 runs one query at a time anyway
		await content.delete(collection, id);
		// oxlint-disable-next-line no-await-in-loop -- as above
		if ((await handleContentPermanentDelete(db, collection, id)).success) deleted++;
	}
	await sweep(tables, collection, now);

	if (deleted > 0) {
		ctx.log.info(`Deleted ${counted(deleted)} of "${collection}" created before ${before}`);
	}
	if (deleted < due.length) {
		ctx.log.error(`Could not delete ${counted(due.length - deleted)} of "${collection}"`);
	}
	if (old.length > due.length) {
		ctx.log.warn(`More entries of "${collection}" are due; the next run goes on`);
	}
}

/** Called by EmDash with the options of the `entryRetention()` descriptor. */
export function createPlugin(options: EntryRetentionOptions) {
	const periods = Object.entries(checked(options).months);
	return definePlugin({
		...PLUGIN,
		displayName: "Entry retention",
		description: `Deletes old entries for good: ${periods.map(([collection, months]) => `${collection} after ${months} ${months === 1 ? "month" : "months"}`).join(", ")}`,
		hooks: {
			"plugin:activate": async (_event, { cron }) => {
				await cron!.schedule("delete", { schedule: "37 3 * * *" });
			},
			cron: {
				timeout: 300_000,
				handler: async (_event, ctx) => {
					const now = new Date();
					for (const [collection, months] of periods) {
						try {
							// oxlint-disable-next-line no-await-in-loop -- D1 runs one query at a time anyway
							await deleteOld(ctx, collection, monthsBefore(now, months), now);
						} catch (error) {
							ctx.log.error(`Deleting old entries of "${collection}" failed`, error);
						}
					}
				},
			},
		},
	});
}
