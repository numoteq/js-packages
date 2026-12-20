/** Script host rewriting, upstream request headers and response rebuilding. */

const encoder = new TextEncoder();

/** Cookies forwarded to sGTM. Everything else stays between the browser and the site. */
export const COOKIE_ALLOW =
	/^(_ga|_gid|_gcl_|_fbp$|_fbc$|FPID$|FPLC$|FPAU$|FPGCL|FPGSID$|_gtmeec$|sznaiid$|hg_ocm_id$|_dm_session_attributes$)/;

/**
 * Seznam's `sul.js` identity cookies, which its server-to-server measurement needs. Their names are
 * too generic to allow by name (a site may keep its own session in `sid`), so they pass only in
 * Seznam's value format, and nothing expires them by name.
 */
const SEZNAM_ID_COOKIES = new Map<string, RegExp>([
	["sid", /^id(=|%3D)\d+/i],
	["udid", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i],
]);

function isForwarded(pair: string): boolean {
	const separator = pair.indexOf("=");
	const name = separator === -1 ? pair : pair.slice(0, separator);
	if (COOKIE_ALLOW.test(name)) return true;
	const format = SEZNAM_ID_COOKIES.get(name);
	return format !== undefined && separator !== -1 && format.test(pair.slice(separator + 1));
}

/** Never forwarded: credentials of the site and the hop-by-hop address chain we rebuild. */
const DROPPED = new Set(["authorization", "proxy-authorization", "cookie", "x-forwarded-for"]);

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from: number): number {
	const last = haystack.length - needle.length;
	outer: for (let index = from; index <= last; index += 1) {
		for (let offset = 0; offset < needle.length; offset += 1) {
			if (haystack[index + offset] !== needle[offset]) continue outer;
		}
		return index;
	}
	return -1;
}

export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
	const output = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
	let offset = 0;
	for (const chunk of chunks) {
		output.set(chunk, offset);
		offset += chunk.length;
	}
	return output;
}

/** Byte-level, because container bundles may carry non-ASCII data that re-encoding could corrupt. */
function replaceBytes(input: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array {
	const chunks: Uint8Array[] = [];
	let cursor = 0;
	for (
		let found = indexOfBytes(input, from, 0);
		found !== -1;
		found = indexOfBytes(input, from, cursor)
	) {
		chunks.push(input.subarray(cursor, found), to);
		cursor = found + from.length;
	}
	if (cursor === 0) return input;
	chunks.push(input.subarray(cursor));
	return concatBytes(chunks);
}

/** A byte that may continue a hostname: a match followed by one is part of a longer host. */
function continuesHost(byte: number | undefined): boolean {
	if (byte === undefined) return false;
	return (
		(byte >= 0x30 && byte <= 0x39) ||
		(byte >= 0x41 && byte <= 0x5a) ||
		(byte >= 0x61 && byte <= 0x7a) ||
		byte === 0x2d ||
		byte === 0x2e
	);
}

/** Like {@link replaceBytes}, for a host: `https://www.google.com.au` is not `https://www.google.com`. */
function replaceHost(input: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array {
	const chunks: Uint8Array[] = [];
	let cursor = 0;
	for (let found = indexOfBytes(input, from, 0); found !== -1;) {
		const end = found + from.length;
		if (!continuesHost(input[end])) {
			chunks.push(input.subarray(cursor, found), to);
			cursor = end;
		}
		found = indexOfBytes(input, from, end);
	}
	if (cursor === 0) return input;
	chunks.push(input.subarray(cursor));
	return concatBytes(chunks);
}

/**
 * Points a served script at this site. `https://www.googletagmanager.com` becomes
 * `${origin}${prefix}` and the bare host in the container blob becomes `${host}${prefix}`, so
 * dependencies and the gateway health check load first-party too. Every Google measurement host
 * in `external.hosts` becomes `${origin}${external.prefix}/<google host>`, in both shapes the
 * scripts write it: a full `https://<host>` URL, and the bare quoted host they prepend
 * `https://` to. The escaped `googletagmanager\.com` the container uses for its own hostname
 * check, and the hostname patterns, stay untouched.
 */
export function rewriteGtmHosts(
	source: Uint8Array,
	site: { origin: string; host: string; prefix: string },
	external?: { prefix: string; hosts: readonly string[] },
): Uint8Array {
	let output = replaceBytes(
		source,
		encoder.encode("https://www.googletagmanager.com"),
		encoder.encode(`${site.origin}${site.prefix}`),
	);
	output = replaceBytes(
		output,
		encoder.encode("www.googletagmanager.com"),
		encoder.encode(`${site.host}${site.prefix}`),
	);
	for (const google of external?.hosts ?? []) {
		output = replaceHost(
			output,
			encoder.encode(`https://${google}`),
			encoder.encode(`${site.origin}${external!.prefix}/${google}`),
		);
		output = replaceBytes(
			output,
			encoder.encode(`"${google}"`),
			encoder.encode(`"${site.host}${external!.prefix}/${google}"`),
		);
	}
	return output;
}

export function isJavaScript(response: Response): boolean {
	const type = response.headers.get("content-type")?.toLowerCase() ?? "";
	return type.includes("javascript") || type.includes("ecmascript");
}

export function filterCookies(header: string | null): string {
	if (!header) return "";
	return header
		.split(";")
		.map((pair) => pair.trim())
		.filter((pair) => pair !== "" && isForwarded(pair))
		.join("; ");
}

/** Analytics storage among the allowed cookies; the rest of them are ad storage. */
export const ANALYTICS_COOKIE = /^(_ga$|_ga_|_gid$|FPID$|FPLC$|FPGSID$)/;

/**
 * The same allowlist as name patterns (`*` is a prefix), for the consent manager's own cleanup in
 * the browser. It only reaches cookies JavaScript can see: `FPID`, `FPLC` and `FPGSID` are set
 * `HttpOnly`, so they are covered by the server-side expiry in `cookies.ts` alone.
 */
export const MEASUREMENT_COOKIE_PATTERNS = ["_ga", "_ga_*", "_gid"] as const;
export const MARKETING_COOKIE_PATTERNS = ["_gcl_*", "_fbp", "_fbc", "_gtmeec"] as const;

/** The allowed cookies of the storage the visitor consented to, as a `cookie` header. */
export function consentedCookies(
	header: string | undefined,
	consent: { readonly analytics: boolean; readonly ads: boolean },
): string {
	return filterCookies(header ?? null)
		.split("; ")
		.filter((pair) => {
			if (pair === "") return false;
			return ANALYTICS_COOKIE.test(pair.split("=", 1)[0]!) ? consent.analytics : consent.ads;
		})
		.join("; ");
}

/**
 * Headers of a forwarded request. Everything the browser sent is kept, Cloudflare headers
 * included, so sGTM tags can read `cf-*`; only credentials, `cookie` and `x-forwarded-for` are
 * narrowed or replaced. sGTM gets the analytics cookies alone.
 */
export function upstreamHeaders(request: Request, clientIp: string | undefined): Headers {
	const url = new URL(request.url);
	const headers = new Headers();
	for (const [name, value] of request.headers) {
		if (DROPPED.has(name)) continue;
		headers.set(name, value);
	}
	const cookie = filterCookies(request.headers.get("cookie"));
	if (cookie !== "") headers.set("cookie", cookie);
	if (clientIp) headers.set("x-forwarded-for", clientIp);
	headers.set("x-forwarded-host", url.host);
	headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
	return headers;
}

/** The visitor's location as Cloudflare resolved it; empty outside Workers. */
export interface Geo {
	readonly country?: string | undefined;
	readonly region?: string | undefined;
	readonly city?: string | undefined;
	readonly latitude?: string | undefined;
	readonly longitude?: string | undefined;
}

/** A non-empty string or a number as text, else `undefined`. */
function text(value: unknown): string | undefined {
	if (typeof value === "number") return String(value);
	return typeof value === "string" && value !== "" ? value : undefined;
}

/** `request.cf` on Workers, else Cloudflare's `cf-ipcountry` header, else nothing. */
export function geoOf(request: Request): Geo {
	const cf = (request as { cf?: Record<string, unknown> }).cf;
	const country = text(cf?.["country"]) ?? request.headers.get("cf-ipcountry") ?? undefined;
	return {
		country: country === "XX" || country === "T1" ? undefined : country,
		region: text(cf?.["regionCode"]),
		city: text(cf?.["city"]),
		latitude: text(cf?.["latitude"]),
		longitude: text(cf?.["longitude"]),
	};
}

/**
 * Headers of a request forwarded to the Google tag gateway: the sGTM headers without Cloudflare's
 * own and without the site's `host`, which the gateway answers with 404, plus the visitor's location the gateway documents (`X-Forwarded-Country`, `-Region`,
 * `-Geolocation`), so Google resolves the visitor and not the Worker.
 */
export function gatewayHeaders(request: Request, clientIp: string | undefined): Headers {
	const headers = new Headers();
	for (const [name, value] of upstreamHeaders(request, clientIp)) {
		if (name !== "host" && !name.startsWith("cf-")) headers.set(name, value);
	}
	const geo = geoOf(request);
	if (geo.country) headers.set("x-forwarded-country", geo.country);
	if (geo.region) headers.set("x-forwarded-region", geo.region);
	if (geo.latitude && geo.longitude) {
		headers.set(
			"x-forwarded-geolocation",
			`latlong=${geo.latitude},${geo.longitude};city=${geo.city ?? ""}`,
		);
	}
	return headers;
}

/**
 * Wraps a new body in the upstream response's status and headers. Length, encoding and validators
 * describe the old body and are dropped; every `Set-Cookie` is kept.
 */
export function rebuildResponse(
	response: Response,
	body: Uint8Array,
	overrides: Record<string, string> = {},
): Response {
	const headers = new Headers();
	for (const [name, value] of response.headers) {
		if (["set-cookie", "content-length", "content-encoding", "etag"].includes(name)) continue;
		headers.set(name, value);
	}
	for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
	for (const [name, value] of Object.entries(overrides)) headers.set(name, value);
	return new Response(body as BodyInit, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}
