import type { PluginDescriptor } from "emdash";

import pkg from "../../package.json" with { type: "json" };

export interface EntryRetentionOptions {
	/** Slugs of the collections whose old entries are deleted. No other one is ever touched. */
	readonly collections: ReadonlyArray<string>;
	/** How many calendar months an entry is kept for, from its creation. */
	readonly months: number;
}

export const PLUGIN = { id: "entry-retention", version: pkg.version };

/** Fails rather than guess: a wrong period would delete what it must not. */
export function checked({ collections, months }: EntryRetentionOptions): EntryRetentionOptions {
	if (!Array.isArray(collections) || collections.length === 0) {
		throw new Error("entryRetention() needs `collections`, the slugs of at least one collection");
	}
	const wrong = collections.find((slug) => !/^[a-z][a-z0-9_]*$/.test(slug));
	if (wrong !== undefined) {
		throw new Error(`entryRetention(): "${wrong}" is not a slug of a collection`);
	}
	if (!Number.isInteger(months) || months < 1) {
		throw new Error("entryRetention() needs `months`, a whole number of at least 1");
	}
	return { collections: [...new Set(collections)], months };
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
