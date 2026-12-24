import type { PluginDescriptor } from "emdash";

import pkg from "../../package.json" with { type: "json" };

/** The texts of the admin page, in English. */
export const LABELS = {
	page: "Cookie choices",
	id: "ID of the visitor's choice",
	show: "Show",
	none: "No record with this ID",
	more: "Only the newest 100 records are shown",
	givenAt: "Given (visitor's clock)",
	recordedAt: "Stored (server's clock)",
	action: "Action",
	choice: "Allowed",
	withdrawn: "Withdrawn",
	surface: "Place",
	site: "Website",
	text: "Text shown",
	remove: "Delete these records",
	confirm: "The website can then no longer prove these choices.",
	keep: "Keep",
	removed: "Deleted records:",
};

export type VisitorChoicesLabels = Readonly<Partial<typeof LABELS>>;

export interface VisitorChoicesOptions {
	/** The texts of the admin page. Each defaults to English. */
	readonly labels?: VisitorChoicesLabels;
}

// Names that no filter list of an ad blocker hides or blocks, unlike `cookie-consent` and the like.
export const PLUGIN = { id: "visitor-choices", version: pkg.version };

/** Keeps a record of every cookie choice, for the `plugins` of the `emdash()` integration. */
export function visitorChoices({
	labels = {},
}: VisitorChoicesOptions = {}): PluginDescriptor<VisitorChoicesLabels> {
	return {
		...PLUGIN,
		format: "native",
		entrypoint: "@numoteq/emdash-kit/visitor-choices/plugin",
		adminPages: [{ path: "/", label: labels.page ?? LABELS.page, icon: "list" }],
		options: labels,
	};
}
