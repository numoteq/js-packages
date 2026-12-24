import { z } from "astro/zod";
import { definePlugin, PluginRouteError } from "emdash";
import type { RouteContext } from "emdash";

import { checkDraft } from "./draft.js";
import { collectionShape, entryByIdOrSlug, sampleEntry } from "./entry.js";
import { PLUGIN } from "./index.js";
import { cms, type Cms } from "./render.js";
import { richTextElements } from "./rich-text.js";

const collection = z.string().min(1).describe("Collection slug, from schema_list_collections");

const page = z
	.string()
	.regex(/^\/(?!\/|_emdash)/)
	.optional()
	.describe(
		"Only for entries without a page of their own, such as site-wide texts: the path of a page that shows them, for example /",
	);

const RICH_TEXT = {
	description:
		"What the rich text (portableText) of this website can hold: paragraphs, pictures, videos, files, YouTube, tables and more, " +
		"each with the exact JSON to write. `fields` names the fields where the site's own page showed it just now, " +
		"and `fields_not_on_page` the fields that page shows nothing from: do not write there. " +
		"Call it before putting anything but plain text into rich text, and before saying that the site cannot do something. " +
		"Changes nothing.",
	input: z.object({ collection, page }),
};

const DRAFT = {
	description:
		"What a visitor would see on an entry's page if its draft were published: headings, text, pictures, videos, files, embeds and links in order. " +
		"`does_not_show` lists every stored element that puts nothing on the page though it should. " +
		"Call it after saving a draft and before content_publish; publish only when nothing is listed there. " +
		"`fields_not_on_page` names fields the page shows nothing from, not even a plain paragraph, so nobody sees what you write there. " +
		"What they already hold is no fault of the draft. " +
		"Neither are the blocks in `off_or_empty`, which show nothing because somebody switched them off or left them empty: " +
		"it is a fault only when the one you worked on is there. " +
		"It reads the page's HTML, so it says nothing about colours, sizes or positions. Changes nothing.",
	input: z.object({
		collection,
		id: z.string().min(1).describe("The entry's id or slug"),
		page,
	}),
};

/** EmDash's handlers, for a caller whose token may read content as well as call plugin tools. */
function handlers(): Cms {
	const store = cms.getStore();
	if (!store) {
		throw new PluginRouteError(
			"NOT_CONFIGURED",
			"The site has pageCheck() but not pageCheckRenderer() in its `integrations`",
			501,
		);
	}
	if (
		store.scopes &&
		!store.scopes.some((scope) => scope === "admin" || scope === "content:read")
	) {
		throw new PluginRouteError("INSUFFICIENT_SCOPE", "The token needs the scope content:read", 403);
	}
	return store;
}

/** Called by EmDash for the `pageCheck()` descriptor. */
export function createPlugin() {
	return definePlugin({
		...PLUGIN,
		displayName: "Page check",
		description: "Tells agents what rich text can hold and what a draft shows on its page",
		capabilities: ["content:read"],
		routes: {
			"rich-text": {
				permission: "content:read_drafts",
				input: RICH_TEXT.input,
				handler: async ({ input, request }: RouteContext<z.infer<typeof RICH_TEXT.input>>) => {
					const { getManifest } = handlers();
					const [shape, manifest] = await Promise.all([
						collectionShape(input.collection),
						getManifest(),
					]);
					return richTextElements(
						shape,
						await sampleEntry(shape),
						input.page,
						manifest,
						new URL(request.url).origin,
					);
				},
			},
			draft: {
				permission: "content:read_drafts",
				input: DRAFT.input,
				handler: async ({ input, request }: RouteContext<z.infer<typeof DRAFT.input>>) => {
					handlers();
					const shape = await collectionShape(input.collection);
					const entry = await entryByIdOrSlug(shape, input.id);
					const path = input.page ?? entry.path;
					if (!path) {
						throw new PluginRouteError(
							"NO_PAGE",
							`Entries of "${shape.slug}" have no page of their own. Pass \`page\`, the path of a page that shows this one.`,
							400,
						);
					}
					return checkDraft(shape, entry, path, new URL(request.url).origin);
				},
			},
		},
		mcp: {
			tools: {
				rich_text: { ...RICH_TEXT, route: "rich-text" },
				draft: { ...DRAFT, route: "draft" },
			},
		},
	});
}
