import { candidates, MEDIA_NAMES, paragraph, SAMPLE_MEDIA, type Candidate } from "./catalogue.js";
import { MAX_RENDERS, renderer, type RenderData } from "./draft.js";
import { added, between, hasMark, mark } from "./edit.js";
import type { CollectionShape, Data, RichTextField, StoredEntry } from "./entry.js";
import { readPage, type PageContent } from "./page.js";
import type { Cms } from "./render.js";

/** One element in one place for rich text. */
interface Trial {
	readonly place: RichTextField;
	readonly candidate: Candidate;
	readonly value: Data;
	readonly index: number;
}

type Answer = "shows" | "nothing" | "unknown";

const nameOf = ({ field, block }: RichTextField) =>
	block ? `${field} > ${block.type} > ${block.field}` : field;

const elementsIn = (parts: readonly string[]) => parts.join("\n").match(/^</gm)?.length ?? 0;

/** Puts every element into every place, in memory, and looks for them on the entry's page. */
async function tryOut(
	shape: CollectionShape,
	data: Data,
	trials: readonly Trial[],
	render: RenderData,
): Promise<{ status: number; path: string; answers: ReadonlyMap<Trial, Answer> }> {
	const holding = (valuesIn: (place: RichTextField) => readonly Data[]) =>
		shape.richText.reduce((next, place) => {
			const values = valuesIn(place);
			return values.length > 0 ? added(shape, next, place, values) : next;
		}, data);
	const withTrials = (some: readonly Trial[]) =>
		holding((place) => some.filter((trial) => trial.place === place).map(({ value }) => value));

	const answers = new Map<Trial, Answer>(trials.map((trial) => [trial, "unknown"]));
	const [base, all] = await Promise.all([render(data), render(withTrials(trials))]);
	const { status, path } = base;
	if (status !== 200) return { status, path, answers };

	const note = (some: readonly Trial[], html: string) => {
		const page = readPage(html);
		for (const trial of some) if (hasMark(page, trial.index)) answers.set(trial, "shows");
	};
	if (all.status === 200) note(trials, all.html);
	else {
		// Something in there broke the page: each element on its own, wherever it can go.
		const types = [...new Set(trials.map(({ candidate }) => candidate))].slice(0, MAX_RENDERS - 2);
		await Promise.all(
			types.map(async (type) => {
				const some = trials.filter(({ candidate }) => candidate === type);
				const page = await render(withTrials(some));
				if (page.status === 200) note(some, page.html);
			}),
		);
		return { status, path, answers };
	}

	// No mark: an element without words or files, or one the page left out. A place whose
	// paragraph does not show tells nothing about its elements.
	const open = trials.filter(
		(trial) =>
			answers.get(trial) !== "shows" &&
			trials.some(
				(other) =>
					other.place === trial.place &&
					other.candidate.type === "paragraph" &&
					answers.get(other) === "shows",
			),
	);
	if (open.length === 0) return { status, path, answers };
	// Each between two marked paragraphs, all on one page: what stands between the two is the
	// element's own. A second page has the paragraphs alone. One page per element would be exact
	// as well, but a layout may have dozens of places, each with its own queries.
	const fence = (index: number) =>
		mark(paragraph(`page-check-${trials.length + index}`), trials.length + index);
	const fenced = (withElements: boolean) =>
		holding((place) =>
			open.flatMap((trial, index) =>
				trial.place === place
					? [fence(2 * index), ...(withElements ? [trial.value] : []), fence(2 * index + 1)]
					: [],
			),
		);
	const pages = await Promise.all([render(fenced(true)), render(fenced(false))]);
	if (pages.some((page) => page.status !== 200)) return { status, path, answers };
	const [full, bare] = pages.map(({ html }) => readPage(html)) as [PageContent, PageContent];
	const compared = open.map((trial, index) => {
		const first = trials.length + 2 * index;
		const [own, none] = [between(full, first, first + 1), between(bare, first, first + 1)];
		return {
			trial,
			known: none.length > 0 && own.length === none.length,
			same: own.join("\n") === none.join("\n"),
			more: elementsIn(own) - elementsIn(none),
		};
	});
	// An element the site shows elsewhere than in its place would look as if it showed nothing.
	const allInPlace = compared.reduce((sum, { more }) => sum + more, 0) === full.size - bare.size;
	for (const { trial, known, same, more } of compared) {
		if (!known) continue;
		if (more > 0) answers.set(trial, "shows");
		else if (same && allInPlace) answers.set(trial, "nothing");
	}
	return { status, path, answers };
}

const MADE_UP =
	"Not tried, because the values of the example are made up. Try real ones in a draft and check the draft";

export interface RichTextReport {
	how: string;
	elements: Array<{ type: string; use: string; example: Data; fields: string[] }>;
	fields_not_on_page: string[];
	does_not_show: Array<{ type: string; fields: string[] }>;
	not_verified: Array<{ fields: string[]; why: string; types: string[] | "every element" }>;
	checked_on: string | null;
}

const HOW =
	"Add an element to the array of the field, between the other blocks, and give it a unique `_key`. " +
	"In a file, replace <id>, <storageKey> and <filename> with the values media_list returns for it, " +
	"and width and height with its own (leave them out when it has none). " +
	"These are elements of rich text, not layout blocks: no block type has to exist for them.";

/** Reports what the rich text of a collection can hold: offered by the editor, shown by the site. */
export async function richTextElements(
	shape: CollectionShape,
	entry: StoredEntry | undefined,
	page: string | undefined,
	manifest: Awaited<ReturnType<Cms["getManifest"]>>,
	origin: string,
): Promise<RichTextReport> {
	const all = candidates(manifest.plugins);
	const offered = all.filter(({ guessed }) => !guessed);
	const path = page ?? entry?.path;
	const places = shape.richText;
	const trials = places
		.flatMap((place) => offered.map((candidate) => ({ place, candidate })))
		.map(({ place, candidate }, index): Trial => {
			const example = candidate.saved ?? candidate.example;
			const value = mark({ ...example(SAMPLE_MEDIA), _key: `page-check-${index}` }, index);
			return { place, candidate, value, index };
		});
	const {
		status,
		path: shownOn,
		answers,
	} = entry && path && trials.length > 0
		? await tryOut(shape, entry.data, trials, renderer(shape, entry, path, origin))
		: { status: undefined, path: undefined, answers: new Map<Trial, Answer>() };

	const answer = (candidate: Candidate, place: RichTextField): Answer => {
		const trial = trials.find((each) => each.candidate === candidate && each.place === place);
		return (trial && answers.get(trial)) ?? "unknown";
	};
	const fieldsWith = (candidate: Candidate, wanted: Answer) =>
		places.filter((place) => answer(candidate, place) === wanted).map(nameOf);
	const why =
		path && entry
			? status === 200
				? "The page checked does not show this field, or not always. Try it in a draft and check the draft"
				: `The page checked answered ${status ?? "nothing"}`
			: "No published entry of the collection has a page of its own to try it on. Pass `page` when another page shows it";

	const report: RichTextReport = {
		how: HOW,
		elements: [],
		fields_not_on_page: [],
		does_not_show: [],
		not_verified: [],
		checked_on: shownOn ?? (entry && path) ?? null,
	};
	const unverified = (reason: string, fields: string[], types: string[]) => {
		if (fields.length === 0 || types.length === 0) return;
		report.not_verified.push({
			fields,
			why: reason,
			types: types.length === offered.length ? "every element" : types,
		});
	};
	const unknownIn = (place: RichTextField) =>
		offered.filter((candidate) => answer(candidate, place) === "unknown").map(({ type }) => type);
	const untold = places.filter((place) => unknownIn(place).length === offered.length);
	// Not even a paragraph shows on the entry's own page: a field the page does not read.
	const isOwnPage = status === 200 && !page && (shownOn === path || untold.length < places.length);
	const unread = isOwnPage ? untold.filter(({ block }) => !block) : [];
	report.fields_not_on_page = unread.map(nameOf);
	const blank = untold.filter((place) => !unread.includes(place));
	const told = places.filter((place) => !untold.includes(place));
	for (const candidate of all) {
		const { type, use } = candidate;
		const nothing = fieldsWith(candidate, "nothing");
		// Still an element of the site when nothing speaks against it: the example is worth a try.
		if (nothing.length < places.length) {
			report.elements.push({
				type,
				use,
				example: candidate.example(MEDIA_NAMES),
				fields: fieldsWith(candidate, "shows"),
			});
		}
		if (nothing.length > 0) report.does_not_show.push({ type, fields: nothing });
	}
	unverified(why, blank.map(nameOf), blank.length > 0 ? unknownIn(blank[0]!) : []);
	for (const place of told) unverified(why, [nameOf(place)], unknownIn(place));
	unverified(
		MADE_UP,
		told.map(nameOf),
		all.filter(({ guessed }) => guessed).map(({ type }) => type),
	);
	return report;
}
