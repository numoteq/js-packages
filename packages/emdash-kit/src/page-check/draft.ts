import { getDb } from "emdash/runtime";

import { elementsOf, excerpt, hasMark, marked, MAX_MARKS, without, type Element } from "./edit.js";
import type { CollectionShape, Data, StoredEntry } from "./entry.js";
import { readPage, type PageContent, type Shown } from "./page.js";
import { renderPage, type RenderedPage } from "./render.js";

/** Each render costs the request the time and the queries of one page view. */
export const MAX_RENDERS = 24;

export type RenderData = (data: Data) => Promise<RenderedPage>;

export function renderer(shape: CollectionShape, entry: StoredEntry, path: string, origin: string) {
	return (data: Data) =>
		renderPage(new URL(path, origin), {
			entry: { collection: shape.slug, id: entry.id },
			change: data === entry.data ? undefined : entry.change(data),
		});
}

/**
 * Whether leaving something out of the entry took something off the page. `undefined` when the page
 * only changed in words, such as a reading time, which says nothing about the element itself.
 */
export function tookAway(before: PageContent, after: PageContent): boolean | undefined {
	if (after.size < before.size) return true;
	return after.print === before.print ? false : undefined;
}

interface Verdict {
	readonly silent: Element[];
	readonly unclear: Element[];
}

/** Finds the elements of the entry that put nothing on its page. */
async function findSilent(
	elements: readonly Element[],
	data: Data,
	base: RenderedPage,
	render: RenderData,
): Promise<Verdict> {
	const markedPage = await render(marked(data, elements));
	const seen = readPage(markedPage.status === 200 ? markedPage.html : "");
	const open = elements.filter((_, index) => !hasMark(seen, index));
	if (open.length === 0) return { silent: [], unclear: [] };

	const before = readPage(base.html);
	const test = async (some: readonly Element[]) => {
		const page = await render(without(data, some));
		return page.status === 200 ? tookAway(before, readPage(page.html)) : undefined;
	};
	// Usually nothing or everything without a mark is missing, and one render tells.
	const together = await test(open);
	if (together === false) return { silent: outermost(open), unclear: [] };
	const results = new Map(
		open.length === 1
			? [[open[0]!, together]]
			: await Promise.all(
					open
						.slice(0, MAX_RENDERS - 3)
						.map(async (each): Promise<[Element, boolean | undefined]> => [
							each,
							await test([each]),
						]),
				),
	);
	const silent = outermost(open.filter((each) => results.get(each) === false));
	const unclear = open.filter(
		(each) => results.get(each) === undefined && !(each.parent && silent.includes(each.parent)),
	);
	return { silent, unclear };
}

/** Without the elements inside a block that is there itself. */
const outermost = (elements: readonly Element[]) =>
	elements.filter(({ parent }) => !parent || !elements.includes(parent));

const STORED_URL = /\/_emdash\/api\/media\/file\/([^"'\s?#\\]+)/g;

/** Files the draft names that the Media Library does not have. */
async function missingFiles(data: Data): Promise<string[]> {
	const keys = [
		...new Set(
			Array.from(JSON.stringify(data).matchAll(STORED_URL), ([, key]) => decodeURIComponent(key!)),
		),
	];
	if (keys.length === 0) return [];
	const db = await getDb();
	const found = new Set<string>();
	// D1 binds at most 100 values in a query.
	for (let start = 0; start < keys.length; start += 90) {
		// oxlint-disable-next-line no-await-in-loop -- one batch is the rule
		const rows = await db
			.selectFrom("media")
			.select("storage_key")
			.where("storage_key", "in", keys.slice(start, start + 90))
			.execute();
		for (const { storage_key } of rows) found.add(storage_key);
	}
	return keys.filter((key) => !found.has(key));
}

const MAX_SHOWN = 150;
const MAX_TEXT = 200;
const clip = (item: Shown): Shown =>
	"text" in item && item.text.length > MAX_TEXT
		? { ...item, text: `${item.text.slice(0, MAX_TEXT)}…` }
		: item;

const describe = ({ type, where, value }: Element) => {
	const text = excerpt(value);
	return { type, where, ...(text && { text }) };
};

export interface DraftReport {
	page: string;
	showing: "draft" | "published content, there is no newer draft" | "unpublished entry";
	result: string;
	does_not_show: Array<{ type: string; where: string; text?: string }>;
	not_sure: Array<{ type: string; where: string; text?: string }>;
	missing_files: string[];
	on_page: Shown[];
	on_page_cut?: string;
}

/** Reports what the page of an entry shows of its draft. */
export async function checkDraft(
	shape: CollectionShape,
	entry: StoredEntry,
	path: string,
	origin: string,
): Promise<DraftReport> {
	const render = renderer(shape, entry, path, origin);
	const showing = entry.published
		? entry.hasDraft
			? "draft"
			: "published content, there is no newer draft"
		: "unpublished entry";
	const elements = elementsOf(shape, entry.data).slice(0, MAX_MARKS);
	const [base, missing] = await Promise.all([render(entry.data), missingFiles(entry.data)]);
	if (base.status !== 200) {
		return {
			page: base.path,
			showing,
			result: `The page answered ${base.status} instead of showing the draft. Do not publish it.`,
			does_not_show: [],
			not_sure: elements.map(describe),
			missing_files: missing,
			on_page: [],
		};
	}
	const { silent, unclear } = await findSilent(elements, entry.data, base, render);
	const { shown } = readPage(base.html);
	const problems = [
		silent.length > 0 &&
			`${silent.length} of ${elements.length} stored elements put nothing on the page`,
		unclear.length > 0 && `${unclear.length} could not be checked`,
		missing.length > 0 && `${missing.length} files are not in the Media Library`,
	].filter(Boolean);
	return {
		page: base.path,
		showing,
		result:
			problems.length > 0
				? `${problems.join("; ")}.`
				: `All ${elements.length} stored elements show on the page.`,
		does_not_show: silent.map(describe),
		not_sure: unclear.map(describe),
		missing_files: missing,
		on_page: shown.slice(0, MAX_SHOWN).map(clip),
		...(shown.length > MAX_SHOWN && {
			on_page_cut: `The first ${MAX_SHOWN} of ${shown.length} items.`,
		}),
	};
}
