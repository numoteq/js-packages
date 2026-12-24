import type { MiddlewareHandler } from "astro";
import { getRequestContext, runWithContext } from "emdash";
import { getDb } from "emdash/runtime";

import { PLUGIN } from "./index.js";
import { cms, orders, type Cms, type RenderOrder } from "./render.js";

type Db = Awaited<ReturnType<typeof getDb>>;
type KyselyPlugin = Parameters<Db["withPlugin"]>[0];

type Row = Record<string, unknown>;

/** Hands the rows of every query on with the entry's data changed. Nothing is written. */
function changing({ entry, change }: RenderOrder): KyselyPlugin {
	const shown = (row: Row): Row => {
		if (!change) return row;
		if ("draft" in change) return row.data === change.draft ? { ...row, data: change.shown } : row;
		if (row.id !== entry.id) return row;
		const columns = Object.entries(change.columns).filter(([column]) => column in row);
		return { ...row, ...Object.fromEntries(columns) };
	};
	return {
		transformQuery: ({ node }) => node,
		transformResult: async ({ result }) => ({ ...result, rows: result.rows.map(shown) }),
	};
}

const DISCOVERY =
	/^\/(?:_emdash\/)?\.well-known\/oauth-(?:protected-resource|authorization-server)/;

/**
 * An MCP client asks for the scopes the site lists. EmDash lists `mcp:tools`, which it grants to
 * administrators only, and leaves out the scope of a single plugin, which every role may have.
 */
async function listOwnScope(response: Response): Promise<Response> {
	const metadata = (await response.json()) as { scopes_supported?: string[] };
	const scopes = [...(metadata.scopes_supported ?? []), `mcp:tools:${PLUGIN.id}`];
	const headers = new Headers(response.headers);
	headers.delete("content-length");
	return Response.json({ ...metadata, scopes_supported: scopes }, { headers });
}

export const onRequest: MiddlewareHandler = async (context, next) => {
	if (DISCOVERY.test(context.url.pathname)) {
		const response = await next();
		return response.ok ? listOwnScope(response) : response;
	}
	const order = orders.getStore();
	if (!order) {
		const { cfContext, emdash, tokenScopes } = context.locals as {
			cfContext?: unknown;
			emdash?: Partial<Cms>;
			tokenScopes?: string[];
		};
		// Only a signed-in request has the handlers, and only such a one can call a tool.
		const { getManifest } = emdash ?? {};
		if (!getManifest) return next();
		const db = getRequestContext()?.db;
		return cms.run({ getManifest, scopes: tokenScopes, cfContext, db }, next);
	}

	const parent = { ...getRequestContext(), editMode: false };
	// The page's own connection, an anonymous request's, may read a replica that does not have a
	// draft saved a moment ago. The tool's reads the primary, and so does the site-wide one, which
	// stands in where the site's database has no connection per request.
	const db = await runWithContext({ ...parent, db: cms.getStore()?.db }, getDb);
	return runWithContext(
		{
			...parent,
			locale: context.currentLocale,
			preview: order.entry,
			db: db.withPlugin(changing(order)),
		},
		async () => {
			const response = await next();
			// A draft: no cache may keep it, whatever the page asked for.
			context.cache?.set(false);
			const page = new Response(response.body, response);
			page.headers.set("cache-control", "private, no-store");
			return page;
		},
	);
};
