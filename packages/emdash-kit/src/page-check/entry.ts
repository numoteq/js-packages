import {
	BlockTypeRegistry,
	getI18nConfig,
	PluginRouteError,
	SchemaRegistry,
	type BlockFieldDefinition,
	type CollectionWithFields,
} from "emdash";
import { getDb } from "emdash/runtime";

import type { Change } from "./render.js";

export type Data = Record<string, unknown>;

/** A place where a collection takes rich text: a field, or a field of a layout block. */
export interface RichTextField {
	readonly field: string;
	readonly block?: { readonly type: string; readonly field: string };
}

export interface CollectionShape {
	readonly slug: string;
	readonly urlPattern: string | undefined;
	readonly fields: CollectionWithFields["fields"];
	/** The current fields of every layout block type. */
	readonly blocks: ReadonlyMap<
		string,
		{ readonly version: number; readonly fields: readonly BlockFieldDefinition[] }
	>;
	readonly richText: readonly RichTextField[];
}

const fail = (code: string, message: string, status: number): never => {
	throw new PluginRouteError(code, message, status);
};

export async function collectionShape(slug: string): Promise<CollectionShape> {
	const db = await getDb();
	const [collection, types] = await Promise.all([
		new SchemaRegistry(db).getCollectionWithFields(slug),
		new BlockTypeRegistry(db).listBlockTypes(),
	]);
	if (!collection) {
		return fail(
			"NOT_FOUND",
			`No collection "${slug}". schema_list_collections lists the site's collections.`,
			404,
		);
	}
	const blocks = new Map(
		types.map((type) => [
			type.slug,
			{
				version: type.currentVersion,
				fields: type.versions.find(({ version }) => version === type.currentVersion)?.fields ?? [],
			},
		]),
	);
	const richText = collection.fields.flatMap(
		({ slug: field, type, validation }): RichTextField[] => {
			if (type === "portableText") return [{ field }];
			if (type !== "blocks") return [];
			return (validation?.allowedTypes ?? []).flatMap((block) =>
				(blocks.get(block)?.fields ?? [])
					.filter((inner) => inner.type === "portableText")
					.map((inner) => ({ field, block: { type: block, field: inner.slug } })),
			);
		},
	);
	return {
		slug,
		urlPattern: collection.urlPattern,
		fields: collection.fields,
		blocks,
		richText,
	};
}

/** An entry as its preview shows it: the draft, or the content itself when there is none. */
export interface StoredEntry {
	readonly id: string;
	readonly published: boolean;
	readonly hasDraft: boolean;
	/** The entry's address on the site; `undefined` for a collection without pages. */
	readonly path: string | undefined;
	readonly data: Data;
	/** What makes a render show other data in place of `data`. */
	change(data: Data): Change;
}

interface Row extends Data {
	id: string;
	slug: string | null;
	status: string;
	locale: string | null;
	published_at: string | null;
	draft_revision_id: string | null;
	live_revision_id: string | null;
}

const parse = (value: unknown): unknown => {
	if (typeof value !== "string" || !/^[[{]/.test(value)) return value;
	try {
		return JSON.parse(value);
	} catch {
		return value;
	}
};

function pagePath(urlPattern: string, row: Row, slug: string): string | undefined {
	const [year = "", month = "", day = ""] = (row.published_at ?? "").slice(0, 10).split("-");
	const path = urlPattern
		.replaceAll("{slug}", encodeURIComponent(slug))
		.replaceAll("{id}", row.id)
		.replaceAll("{year}", year)
		.replaceAll("{month}", month)
		.replaceAll("{day}", day);
	if (path.includes("{")) return undefined;
	const i18n = getI18nConfig();
	const prefixed =
		i18n &&
		row.locale &&
		i18n.locales.length > 1 &&
		(row.locale !== i18n.defaultLocale || i18n.prefixDefaultLocale);
	return `${prefixed ? `/${row.locale}` : ""}/${path}`.replace(/\/{2,}/g, "/");
}

async function load(shape: CollectionShape, row: Row): Promise<StoredEntry> {
	const db = await getDb();
	const draft = row.draft_revision_id
		? await db
				.selectFrom("revisions")
				.select("data")
				.where("id", "=", row.draft_revision_id)
				.executeTakeFirst()
		: undefined;
	const data = draft
		? (JSON.parse(draft.data) as Data)
		: Object.fromEntries(shape.fields.map(({ slug }) => [slug, parse(row[slug])]));
	const slug = typeof data._slug === "string" ? data._slug : (row.slug ?? row.id);
	return {
		id: row.id,
		published: row.status === "published",
		hasDraft: row.draft_revision_id !== null && row.draft_revision_id !== row.live_revision_id,
		path: shape.urlPattern ? pagePath(shape.urlPattern, row, slug) : undefined,
		data,
		change: (next) =>
			draft
				? { draft: draft.data, shown: JSON.stringify(next) }
				: {
						columns: Object.fromEntries(
							Object.entries(next)
								.filter(([field, value]) => value !== data[field])
								.map(([field, value]) => [field, JSON.stringify(value)]),
						),
					},
	};
}

const table = (collection: string) => `ec_${collection}` as never;

export async function entryByIdOrSlug(shape: CollectionShape, id: string): Promise<StoredEntry> {
	const db = await getDb();
	const rows = (await db
		.selectFrom(table(shape.slug))
		.selectAll()
		.where("deleted_at" as never, "is", null as never)
		.where(({ eb, or }) =>
			or([eb("id" as never, "=", id as never), eb("slug" as never, "=", id as never)]),
		)
		.execute()) as unknown as Row[];
	const [row, ...others] = rows.some((each) => each.id === id)
		? rows.filter((each) => each.id === id)
		: rows;
	if (!row) {
		return fail(
			"NOT_FOUND",
			`No entry "${id}" in "${shape.slug}". Find its slug with content_list or search.`,
			404,
		);
	}
	if (others.length > 0) {
		return fail(
			"AMBIGUOUS",
			`"${id}" is the slug of several language versions. Pass the entry's id instead: ${rows
				.map((each) => `${each.id} (${each.locale})`)
				.join(", ")}.`,
			409,
		);
	}
	return load(shape, row);
}

const RECENT = 20;

/** The published entry whose rich text covers the most of the collection's places for it. */
export async function sampleEntry(shape: CollectionShape): Promise<StoredEntry | undefined> {
	const db = await getDb();
	const rows = (await db
		.selectFrom(table(shape.slug))
		.selectAll()
		.where("deleted_at" as never, "is", null as never)
		.where("status" as never, "=", "published" as never)
		.orderBy("updated_at" as never, "desc")
		.limit(RECENT)
		.execute()) as unknown as Row[];
	const covers = (row: Row) =>
		shape.richText.filter(({ field, block }) => {
			const value = parse(row[field]);
			return block
				? Array.isArray(value) && value.some((each) => (each as Data)?._type === block.type)
				: Array.isArray(value);
		}).length;
	const [best] = rows.toSorted((a, b) => covers(b) - covers(a));
	return best && load(shape, best);
}
