import type { APIRoute } from "astro";
import { GET as transform } from "virtual:@numoteq/emdash-kit/emdash-image-endpoint";

import { servedWidth } from "./widths.js";

export const prerender = false;

/**
 * EmDash's image endpoint for the URLs the image service prints. Any other size, one a stranger made
 * up or one an earlier version of the site printed, redirects to the served width that covers it, so
 * an image never costs more transformations than there are widths. Only `href` and `w` count towards
 * the bill; a parameter not listed here never reaches Cloudflare.
 */
export const GET: APIRoute = (context) => {
	const { pathname, searchParams } = new URL(context.request.url);
	const served = new URLSearchParams();
	for (const name of ["href", "w", "q", "f"]) {
		const value = searchParams.get(name);
		if (name === "w") served.set(name, String(servedWidth(Number.parseInt(value ?? "", 10))));
		else if (value !== null) served.set(name, value);
	}
	// Decoded, so a proxy that encodes the query its own way cannot cause a redirect loop.
	if (JSON.stringify([...served]) === JSON.stringify([...searchParams])) return transform(context);
	return new Response(null, { status: 301, headers: { location: `${pathname}?${served}` } });
};
