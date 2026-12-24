import { candidates, MEDIA_NAMES, SAMPLE_MEDIA, type Candidate } from "./catalogue.js";
import { MAX_RENDERS, renderer, tookAway, type RenderData } from "./draft.js";
import { added, hasMark, mark } from "./edit.js";
import type { CollectionShape, Data, RichTextField, StoredEntry } from "./entry.js";
import { readPage } from "./page.js";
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

/** Puts every element into every place, in memory, and looks for them on the entry's page. */
async function tryOut(
	shape: CollectionShape,
	data: Data,
	trials: readonly Trial[],
	render: RenderData,
): Promise<{ status: number; answers: ReadonlyMap<Trial, Answer> }> {
	const withTrials = (some: readonly Trial[]) =>
		shape.richText.reduce((next, place) => {
			const values = some.filter((trial) => trial.place === place).map(({ value }) => value);
			return values.length > 0 ? added(shape, next, place, values) : next;
		}, data);

	const answers = new Map<Trial, Answer>(trials.map((trial) => [trial, "unknown"]));
	const [base, all] = await Promise.all([render(data), render(withTrials(trials))]);
	if (base.status !== 200) return { status: base.status, answers };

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
		return { status: 200, answers };
	}

	// No mark: an element without words or files, or one the page left out. A place whose
	// paragraph does not show tells nothing about its elements.
	const paragraphs = trials.filter(
		(trial) => trial.candidate.type === "paragraph" && answers.get(trial) === "shows",
	);
	const open = trials.filter(
		(trial) =>
			answers.get(trial) !== "shows" && paragraphs.some(({ place }) => place === trial.place),
	);
	if (open.length === 0) return { status: 200, answers };
	// Compared with paragraphs alone, so that a block added to hold an element does not count.
	const before = readPage((await render(withTrials(paragraphs))).html);
	const adds = async (some: readonly Trial[]) => {
		const page = await render(withTrials([...paragraphs, ...some]));
		return page.status === 200 ? tookAway(readPage(page.html), before) : undefined;
	};
	if ((await adds(open)) === false) {
		for (const trial of open) answers.set(trial, "nothing");
	} else {
		await Promise.all(
			open.slice(0, MAX_RENDERS - 4).map(async (trial) => {
				const shows = await adds([trial]);
				if (shows !== undefined) answers.set(trial, shows ? "shows" : "nothing");
			}),
		);
	}
	return { status: 200, answers };
}

const MADE_UP =
	"It showed nothing for a made-up value. Try a real one in a draft and check the draft";

export interface RichTextReport {
	how: string;
	elements: Array<{ type: string; use: string; example: Data; fields: string[] }>;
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
	const offered = candidates(manifest.plugins);
	const path = page ?? entry?.path;
	const places = shape.richText;
	const trials = places
		.flatMap((place) => offered.map((candidate) => ({ place, candidate })))
		.map(({ place, candidate }, index): Trial => {
			const example = candidate.saved ?? candidate.example;
			const value = mark({ ...example(SAMPLE_MEDIA), _key: `page-check-${index}` }, index);
			return { place, candidate, value, index };
		});
	const { status, answers } =
		entry && path && trials.length > 0
			? await tryOut(shape, entry.data, trials, renderer(shape, entry, path, origin))
			: { status: undefined, answers: new Map<Trial, Answer>() };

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
		does_not_show: [],
		not_verified: [],
		checked_on: (entry && path) ?? null,
	};
	const unverified = (reason: string, fields: string[], types: string[]) => {
		if (fields.length === 0 || types.length === 0) return;
		report.not_verified.push({
			fields,
			why: reason,
			types: types.length === offered.length ? "every element" : types,
		});
	};
	for (const candidate of offered) {
		const { type, use, guessed } = candidate;
		const shows = fieldsWith(candidate, "shows");
		const nothing = fieldsWith(candidate, "nothing");
		// Still an element of the site when nothing speaks against it: the example is worth a try.
		if (nothing.length < places.length || guessed) {
			report.elements.push({ type, use, example: candidate.example(MEDIA_NAMES), fields: shows });
		}
		if (guessed) unverified(MADE_UP, nothing, [type]);
		else if (nothing.length > 0) report.does_not_show.push({ type, fields: nothing });
	}
	const unknownIn = (place: RichTextField) =>
		offered.filter((candidate) => answer(candidate, place) === "unknown").map(({ type }) => type);
	const blank = places.filter((place) => unknownIn(place).length === offered.length);
	unverified(why, blank.map(nameOf), blank.length > 0 ? unknownIn(blank[0]!) : []);
	for (const place of places) {
		if (!blank.includes(place)) unverified(why, [nameOf(place)], unknownIn(place));
	}
	return report;
}
