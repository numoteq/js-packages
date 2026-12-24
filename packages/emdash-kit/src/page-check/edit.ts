import type { CollectionShape, Data, RichTextField } from "./entry.js";
import type { PageContent } from "./page.js";

type Path = ReadonlyArray<string | number>;

/** Something an entry stores that should show on its page: a layout block or a rich text element. */
export interface Element {
	readonly path: Path;
	readonly value: Data;
	readonly type: string;
	/** Where it is, for a person or a model reading the entry's data. */
	readonly where: string;
	/** The layout block it is in. */
	readonly parent: Element | undefined;
}

const isObject = (value: unknown): value is Data =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const objects = (value: unknown) =>
	(Array.isArray(value) ? value : []).flatMap((item, index) =>
		isObject(item) ? [{ item, index }] : [],
	);

const textOf = (value: Data) =>
	objects(value.children)
		.map(({ item }) => (typeof item.text === "string" ? item.text : ""))
		.join("");

/** The words of an element, to recognise it by. */
export function excerpt(value: Data): string | undefined {
	const texts: string[] = [];
	const visit = (each: unknown, key = "") => {
		if (Array.isArray(each)) each.forEach((item) => visit(item, key));
		else if (isObject(each)) for (const [name, inner] of Object.entries(each)) visit(inner, name);
		else if (typeof each === "string" && READABLE.has(key) && each.trim()) texts.push(each.trim());
	};
	visit(value);
	const text = texts.join(" ");
	return text ? (text.length > 100 ? `${text.slice(0, 100)}…` : text) : undefined;
}

const isBlankText = (item: Data) => item._type === "block" && !textOf(item).trim();

const isBlank = (value: unknown) =>
	value === null ||
	value === undefined ||
	value === "" ||
	(Array.isArray(value) && value.every((item) => isObject(item) && isBlankText(item)));

/** A layout block made to hold rich text that holds nothing at all: like a blank paragraph. */
function isBlankBlock(shape: CollectionShape, block: Data): boolean {
	return (
		(shape.blocks.get(String(block._type))?.fields ?? []).some(
			({ slug, type }) => type === "portableText" && Array.isArray(block[slug]),
		) && Object.entries(block).every(([name, value]) => name.startsWith("_") || isBlank(value))
	);
}

/** Field types that say how a block looks or behaves, not what it says. */
const SETTINGS = new Set(["boolean", "number", "integer", "select", "multiSelect"]);

/** Whether a layout block stores nothing a visitor could miss: no text, file, link or list. */
export const holdsNothing = (shape: CollectionShape, { type, value }: Element): boolean => {
	const fields = shape.blocks.get(type)?.fields ?? [];
	return Object.entries(value).every(
		([name, stored]) =>
			name.startsWith("_") ||
			typeof stored === "boolean" ||
			isBlank(stored) ||
			fields.some((field) => field.slug === name && SETTINGS.has(field.type)),
	);
};

/** The yes/no fields of a layout block. */
export const switchesOf = (shape: CollectionShape, { type }: Element): string[] =>
	(shape.blocks.get(type)?.fields ?? [])
		.filter((field) => field.type === "boolean")
		.map(({ slug }) => slug);

/** Every layout block and rich text element of an entry; blank ones are left out. */
export function elementsOf(shape: CollectionShape, data: Data): Element[] {
	const richText = (value: unknown, path: Path, where: string, parent?: Element) =>
		objects(value)
			.filter(({ item }) => !isBlankText(item))
			.map(({ item, index }): Element => ({
				path: path.concat(index),
				value: item,
				type: item._type === "block" ? "text" : String(item._type),
				where: `${where}[${index}]`,
				parent,
			}));
	return shape.fields.flatMap(({ slug, type }) => {
		if (type === "portableText") return richText(data[slug], [slug], slug);
		if (type !== "blocks") return [];
		return objects(data[slug]).flatMap(({ item, index }) => {
			if (isBlankBlock(shape, item)) return [];
			const block: Element = {
				path: [slug, index],
				value: item,
				type: String(item._type),
				where: `${slug}[${index}]`,
				parent: undefined,
			};
			const inner = (shape.blocks.get(block.type)?.fields ?? [])
				.filter((field) => field.type === "portableText")
				.flatMap(({ slug: name }) =>
					richText(item[name], block.path.concat(name), `${block.where}.${name}`, block),
				);
			return [block].concat(inner);
		});
	});
}

function update(
	target: unknown,
	[key, ...rest]: Path,
	change: (value: unknown) => unknown,
): unknown {
	if (key === undefined) return change(target);
	const next = (Array.isArray(target) ? [...target] : { ...(target as Data) }) as Data;
	next[key] = update(next[key], rest, change);
	return next;
}

const REMOVED = Symbol("removed");

/** The entry with elements left out. */
export function without(data: Data, elements: readonly Element[]): Data {
	const emptied = elements
		.filter(({ parent }) => !parent || !elements.includes(parent))
		.reduce((next, { path }) => update(next, path, () => REMOVED) as Data, data);
	const sweep = (value: unknown): unknown => {
		if (Array.isArray(value)) return value.filter((item) => item !== REMOVED).map(sweep);
		return isObject(value)
			? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, sweep(inner)]))
			: value;
	};
	return sweep(emptied) as Data;
}

/** Fields whose text a visitor reads. */
const READABLE = new Set([
	"text",
	"title",
	"heading",
	"label",
	"caption",
	"alt",
	"description",
	"filename",
	"code",
	"html",
]);
/** A file of the Media Library: the ULID its storage key ends with, any marks, the extension. */
const STORED_FILE = /([0-9A-HJKMNP-TV-Z]{26}(?:-mark\d+-)*)(\.[a-z0-9]{2,5})\b/g;

/**
 * Marks pass through a site's code unnoticed: a private-use character after a text, and a suffix
 * in the name of a file. Found on the page, they prove that this very element is there.
 */
const PRIVATE_USE = 0xe000;
export const MAX_MARKS = 0x1800;
const textMark = (index: number) => String.fromCharCode(PRIVATE_USE + index);
const fileMark = (index: number) => `-mark${index}-`;

/** The element with a mark on everything in it that a visitor reads or sees. */
export function mark(value: Data, index: number): Data {
	const visit = (each: unknown, key: string): unknown => {
		if (Array.isArray(each)) return each.map((item) => visit(item, key));
		if (isObject(each)) {
			return Object.fromEntries(
				Object.entries(each).map(([name, inner]) => [name, visit(inner, name)]),
			);
		}
		if (typeof each !== "string") return each;
		if (READABLE.has(key) && each.trim()) {
			// In HTML, after its first text rather than after its markup.
			return key === "html"
				? each.replace(/>([^<>]*[^<>\s][^<>]*)</, (_, text) => `>${text}${textMark(index)}<`)
				: each + textMark(index);
		}
		return each.replace(STORED_FILE, (_, id, extension) => `${id}${fileMark(index)}${extension}`);
	};
	return visit(value, "") as Data;
}

/** Whether the page shows something with the mark; its head and its scripts do not count. */
export const hasMark = ({ print }: PageContent, index: number) =>
	print.includes(textMark(index)) || print.includes(fileMark(index));

/**
 * What the page has between the text with one mark and the text with another, wherever the two
 * follow each other.
 */
export const between = ({ print }: PageContent, first: number, second: number): string[] =>
	print
		.split(textMark(first))
		.slice(1)
		.flatMap((rest) => {
			const end = rest.indexOf(textMark(second));
			return end === -1 ? [] : [rest.slice(0, end)];
		});

export function marked(data: Data, elements: readonly Element[]): Data {
	return elements.reduce(
		(next, { path }, index) => update(next, path, (value) => mark(value as Data, index)) as Data,
		data,
	);
}

/** The entry with another value in place of an element. */
export const replaced = (data: Data, { path }: Element, value: Data): Data =>
	update(data, path, () => value) as Data;

/** The entry with elements added at the end of one of its places for rich text. */
export function added(
	shape: CollectionShape,
	data: Data,
	{ field, block }: RichTextField,
	elements: readonly Data[],
): Data {
	const append = (value: unknown) => [...(Array.isArray(value) ? value : []), ...elements];
	if (!block) return update(data, [field], append) as Data;
	const blocks = Array.isArray(data[field]) ? (data[field] as Data[]) : [];
	const index = blocks.findIndex((each) => each._type === block.type);
	if (index !== -1) return update(data, [field, index, block.field], append) as Data;
	const type = shape.blocks.get(block.type);
	const defaults = (type?.fields ?? []).map(({ slug, defaultValue, validation }) => [
		slug,
		defaultValue ?? validation?.options?.[0],
	]);
	return update(data, [field], () => [
		...blocks,
		{
			...Object.fromEntries(defaults.filter(([, value]) => value !== undefined)),
			_type: block.type,
			_version: type?.version ?? 1,
			_key: `page-check-${block.type}`,
			[block.field]: append(undefined),
		},
	]) as Data;
}
