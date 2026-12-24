import type { PluginDescriptor } from "emdash";

import pkg from "../../package.json" with { type: "json" };

/** How many calendar months an entry is kept for, from its creation, by the slug of its collection. */
type Periods = Readonly<Record<string, number>>;

/** The collections whose old entries are deleted. No other one is ever touched. */
export type EntryRetentionOptions =
	/** Each collection with its own period: `{ months: { messages: 24, ebook_leads: 36 } }`. */
	| { readonly months: Periods; readonly collections?: undefined }
	/** One period for all of them. */
	| { readonly months: number; readonly collections: ReadonlyArray<string> };

export const PLUGIN = { id: "entry-retention", version: pkg.version };

function periodsOf({ collections, months }: EntryRetentionOptions): Periods {
	if (typeof months === "object" && months !== null) {
		if (collections !== undefined) {
			throw new Error("entryRetention() takes `collections` only with one number of `months`");
		}
		return months;
	}
	if (!Array.isArray(collections)) {
		throw new Error("entryRetention() needs `collections`, the slugs of at least one collection");
	}
	return Object.fromEntries(collections.map((slug) => [slug, months]));
}

/** Fails rather than guess: a wrong period would delete what it must not. */
export function checked(options: EntryRetentionOptions): { readonly months: Periods } {
	const months = periodsOf(options);
	const periods = Object.entries(months);
	if (periods.length === 0) throw new Error("entryRetention() needs at least one collection");
	for (const [slug, period] of periods) {
		if (!/^[a-z][a-z0-9_]*$/.test(slug)) {
			throw new Error(`entryRetention(): "${slug}" is not a slug of a collection`);
		}
		if (!Number.isInteger(period) || period < 1) {
			throw new Error(
				`entryRetention(): the months of "${slug}" have to be a whole number of at least 1`,
			);
		}
	}
	return { months };
}

/**
 * Deletes the old entries of the listed collections for good, once a day, for the `plugins` of the
 * `emdash()` integration.
 */
export function entryRetention(
	options: EntryRetentionOptions,
): PluginDescriptor<EntryRetentionOptions> {
	return {
		...PLUGIN,
		format: "native",
		entrypoint: "@numoteq/emdash-kit/entry-retention/plugin",
		options: checked(options),
	};
}
