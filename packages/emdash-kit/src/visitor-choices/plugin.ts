import { z } from "astro/zod";
import { definePlugin } from "emdash";
import type { PluginContext, RouteContext, StorageCollection } from "emdash";

import { monthsBefore } from "../internal/period.js";
import { LABELS, PLUGIN, type VisitorChoicesLabels } from "./index.js";
import { MAX_TEXT, textId } from "./text.js";

/** One choice, as stored. No IP address and no browser: nothing here leads to a person. */
interface Choice {
	/** The random ID c15t gave the browser. */
	readonly subject: string;
	/** The browser's clock, which may be wrong; the order of one visitor's choices is right. */
	readonly givenAt: string;
	/** The server's clock, which the retention counts from. */
	readonly recordedAt: string;
	/** `accept`, `reject`, `custom`, or `earlier` for a choice from before the site kept records. */
	readonly action: string;
	/** Where it was given: `banner` or `dialog`. */
	readonly surface: string;
	readonly choice: Readonly<Record<string, boolean>>;
	/** ID in `texts`; null when the browser sent none this site has signed. */
	readonly text: string | null;
	readonly site: string;
}

/** A version of the banner's text, stored once and never deleted: it holds nothing personal. */
interface Text {
	readonly firstSeen: string;
	readonly shown: unknown;
}

/** c15t's word for each action, and ours. */
const ACTIONS = new Map([
	["all", "accept"],
	["necessary", "reject"],
]);

// Values c15t may extend are only limited in length, so a new one costs no record.
const word = z.string().min(1).max(32);
/** The last time ISO 8601 writes with a four-digit year, so that stored times sort as text. */
const MAX_TIME = Date.UTC(9999, 11, 31);

const input = z.object({
	subject: z.string().regex(/^sub_[1-9A-HJ-NP-Za-km-z]{1,60}$/),
	givenAt: z.number().int().positive().max(MAX_TIME),
	action: word,
	surface: word,
	choice: z.record(word, z.boolean()).refine((choice) => Object.keys(choice).length <= 16),
	text: z.object({ json: z.string().max(MAX_TEXT), signature: z.string().max(64) }).optional(),
});

/**
 * c15t keeps a choice for a year, so nobody relies on a record for longer; then three years, the
 * limitation period of § 30 of the Czech Act 250/2016.
 */
const KEEP_MONTHS = 12 + 36;

const stored = ({ storage }: PluginContext) => ({
	choices: storage.choices as StorageCollection<Choice>,
	texts: storage.texts as StorageCollection<Text>,
});

/** Stores a choice. Insert only: a repeated request changes nothing, nor does a forged one. */
async function add(ctx: RouteContext<z.infer<typeof input>>) {
	const { subject, givenAt, action, surface, choice, text } = ctx.input;
	const { choices, texts } = stored(ctx);
	const recordedAt = new Date().toISOString();
	const id = text ? await textId(text) : null;
	if (text && id) {
		await texts.compareAndSet(id, null, { firstSeen: recordedAt, shown: JSON.parse(text.json) });
	}
	await choices.compareAndSet(`${subject}:${givenAt}`, null, {
		subject,
		givenAt: new Date(givenAt).toISOString(),
		recordedAt,
		action: ACTIONS.get(action) ?? action,
		surface,
		choice,
		text: id,
		site: new URL(ctx.request.url).host,
	});
	return { recorded: true };
}

/** The most rows a storage query returns. */
const PAGE = 100;
/** Three queries each: far below the 10,000 one run of a Worker may send to D1. */
const MAX_PAGES = 100;

/** Deletes the records a query finds, page by page, at most 10,000 at a time. */
async function deleteAll(
	choices: StorageCollection<Choice>,
	where: NonNullable<Parameters<StorageCollection["query"]>[0]>["where"],
): Promise<{ deleted: number; done: boolean }> {
	let deleted = 0;
	for (let page = 0; page < MAX_PAGES; page++) {
		// oxlint-disable-next-line no-await-in-loop -- each page is found after the last one is gone
		const { items, hasMore } = await choices.query({ where, limit: PAGE });
		// oxlint-disable-next-line no-await-in-loop -- as above
		if (items.length > 0) deleted += await choices.deleteMany(items.map(({ id }) => id));
		if (!hasMore) return { deleted, done: true };
	}
	return { deleted, done: false };
}

/** Deletes the records past their retention. What one run does not manage, the next one does. */
async function purge(ctx: PluginContext, now = new Date()) {
	const { deleted, done } = await deleteAll(stored(ctx).choices, {
		recordedAt: { lt: monthsBefore(now, KEEP_MONTHS) },
	});
	if (deleted > 0) ctx.log.info(`Deleted ${deleted} cookie choices past their retention`);
	if (!done) ctx.log.warn("More cookie choices are past their retention; the next run goes on");
}

/** What EmDash's admin sends when the page opens, a button is pressed or the form is sent. */
interface AdminEvent {
	readonly type?: string;
	readonly action_id?: string;
	readonly value?: unknown;
	readonly values?: { readonly subject?: unknown };
}

/** One visitor's records, and the withdrawals: what the choice before allowed and this one not. */
async function history(choices: StorageCollection<Choice>, subject: string) {
	const { items, hasMore } = await choices.query({
		where: { subject },
		orderBy: { givenAt: "desc" },
		limit: PAGE,
	});
	// Told from the order the choices were given in, which they need not have arrived in.
	const records = items.map(({ data }, index) => {
		const before = items[index + 1]?.data.choice ?? {};
		const withdrawn = Object.keys(before).filter((each) => before[each] && !data.choice[each]);
		return { data, withdrawn };
	});
	return { records, hasMore };
}

async function admin(ctx: RouteContext, labels: typeof LABELS) {
	const event = (ctx.input ?? {}) as AdminEvent;
	const { choices, texts } = stored(ctx);
	const page = (subject: string, blocks: object[]) => [
		{ type: "header", text: labels.page },
		{
			type: "form",
			block_id: "find",
			fields: [
				{ type: "text_input", action_id: "subject", label: labels.id, initial_value: subject },
			],
			submit: { label: labels.show, action_id: "find" },
		},
		...blocks,
	];

	if (event.type === "block_action" && event.action_id === "delete") {
		const { deleted } = await deleteAll(choices, { subject: String(event.value) });
		return {
			blocks: page("", []),
			toast: { type: "success", message: `${labels.removed} ${deleted}` },
		};
	}

	const subject = String(event.values?.subject ?? "").trim();
	if (!subject) return { blocks: page("", []) };
	const { records, hasMore } = await history(choices, subject);
	const shown = await texts.getMany([...new Set(records.flatMap(({ data }) => data.text ?? []))]);
	const columns = [
		"givenAt",
		"recordedAt",
		"action",
		"choice",
		"withdrawn",
		"surface",
		"site",
		"text",
	] as const;
	return {
		blocks: page(subject, [
			{
				type: "table",
				page_action_id: "page",
				empty_text: labels.none,
				columns: columns.map((key) => ({ key, label: labels[key] })),
				rows: records.map(({ data, withdrawn }) => ({
					...data,
					choice: Object.entries(data.choice)
						.map(([category, allowed]) => `${category}: ${allowed ? "✓" : "✗"}`)
						.join(", "),
					withdrawn: withdrawn.join(", "),
					text: data.text ?? "",
				})),
			},
			...(hasMore ? [{ type: "context", text: labels.more }] : []),
			...[...shown].map(([id, text]) => ({
				type: "code",
				language: "jsonc",
				code: `// ${id}\n${JSON.stringify(text.shown, null, 2)}`,
			})),
			...(records.length > 0
				? [
						{
							type: "actions",
							elements: [
								{
									type: "button",
									label: labels.remove,
									action_id: "delete",
									value: subject,
									style: "danger",
									confirm: {
										title: labels.remove,
										text: labels.confirm,
										confirm: labels.remove,
										deny: labels.keep,
									},
								},
							],
						},
					]
				: []),
		]),
	};
}

/** Called by EmDash with the options of the `visitorChoices()` descriptor. */
export function createPlugin(own: VisitorChoicesLabels = {}) {
	const labels = { ...LABELS, ...own };
	return definePlugin({
		...PLUGIN,
		displayName: labels.page,
		description: "A record of every cookie choice made on this website",
		storage: {
			choices: { indexes: ["recordedAt", ["subject", "givenAt"]] },
			texts: { indexes: [] },
		},
		admin: { pages: [{ path: "/", label: labels.page, icon: "list" }] },
		hooks: {
			"plugin:activate": async (_event, { cron }) => {
				await cron!.schedule("purge", { schedule: "17 3 * * *" });
			},
			cron: { timeout: 300_000, handler: async (_event, ctx) => purge(ctx) },
		},
		routes: {
			// EmDash refuses a request that another site's page sends.
			add: {
				public: true,
				methods: ["POST"],
				request: { body: "json", maxBytes: 65_536 },
				input,
				handler: add,
			},
			// Administrators only, the deletion included.
			admin: { permission: "plugins:manage", handler: (ctx) => admin(ctx, labels) },
		},
	});
}
