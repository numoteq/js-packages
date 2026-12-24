import { AsyncLocalStorage } from "node:async_hooks";

import { env } from "cloudflare:workers";
import { runWithContext } from "emdash";

/**
 * A page rendered for `pageCheck()`: with the draft of one entry, as its preview would show it,
 * and with some of the entry's stored data changed, in this render only.
 */
export interface RenderOrder {
	readonly entry: { readonly collection: string; readonly id: string };
	readonly change?: Change | undefined;
}

/** Other values for columns of the entry's row, or another text in place of its stored draft. */
export type Change =
	| { readonly columns: Readonly<Record<string, string>> }
	| { readonly draft: string; readonly shown: string };

/** What the tools read from the request they run in, which EmDash does not hand to plugins. */
export interface Cms {
	/** What the caller's token is limited to; a signed-in user has none. */
	readonly scopes: readonly string[] | undefined;
	readonly cfContext: unknown;
	/**
	 * The database connection of the tool's request. A tool call is a POST, which EmDash reads from
	 * D1's primary, and it sends queries made at the same moment to D1 together.
	 */
	readonly db: unknown;
	getManifest(): Promise<{
		plugins: Record<string, { enabled?: boolean; portableTextBlocks?: PluginBlock[] }>;
	}>;
}

/** A rich text block a plugin adds to the editor. */
export interface PluginBlock {
	readonly type: string;
	readonly label: string;
	readonly description?: string;
	readonly fields?: ReadonlyArray<{
		readonly type: string;
		readonly action_id?: string;
		readonly label?: string;
		readonly options?: ReadonlyArray<{ readonly value: string }>;
	}>;
}

/**
 * On `globalThis`, like EmDash's own request context: `astro dev` may load this module twice, once
 * for the middleware and once for the plugin.
 */
function shared<T>(name: string): AsyncLocalStorage<T> {
	const key = Symbol.for(`@numoteq/emdash-kit/page-check/${name}`);
	const scope = globalThis as { [key]?: AsyncLocalStorage<T> };
	return (scope[key] ??= new AsyncLocalStorage<T>());
}

/** Set by the middleware around every request that may call a tool. */
export const cms = shared<Cms>("cms");
/** Set around a page rendered to order. No request from outside can set it. */
export const orders = shared<RenderOrder>("orders");

export interface RenderedPage {
	/** The path that answered, after the site's own redirects. */
	readonly path: string;
	readonly status: number;
	readonly html: string;
}

const MAX_REDIRECTS = 3;

/**
 * Renders one of the site's pages inside the running request, as an anonymous visitor's. The page
 * is never requested over the network: a Worker with `placement` may send even a call to itself to
 * another machine, without what the caller attached to it.
 */
export async function renderPage(url: URL, order: RenderOrder): Promise<RenderedPage> {
	const { default: site } = await import("virtual:@numoteq/emdash-kit/site");
	const context = cms.getStore()?.cfContext;
	const visit = (target: URL) => {
		const request = new Request(target, { headers: { accept: "text/html" } });
		// Outside EmDash's context of the tool's own request, with its user and its caches.
		return orders.run(order, () =>
			runWithContext(undefined as never, () => site.fetch(request, env, context)),
		);
	};
	let target = url;
	for (let redirects = 0; ; redirects++) {
		// oxlint-disable-next-line no-await-in-loop -- each redirect names the next address
		const response = await visit(target);
		const location = response.headers.get("location");
		const next = location ? new URL(location, target) : undefined;
		if (next?.origin === url.origin && redirects < MAX_REDIRECTS) {
			target = next;
			continue;
		}
		const path = target.pathname;
		try {
			// oxlint-disable-next-line no-await-in-loop -- the last step
			return { path, status: response.status, html: await response.text() };
		} catch {
			// The page is sent while it is drawn: a component that throws cuts it short after its status.
			return { path, status: 500, html: "" };
		}
	}
}
