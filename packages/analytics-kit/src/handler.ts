import { Context, Duration, Effect, Layer, Option, Schedule, Schema } from "effect";

import { decodeToken, encodeToken } from "./codec.js";
import { ProxyConfig } from "./config.js";
import { consentOfHit, expireUnconsentedCookies } from "./cookies.js";
import {
	encodedPrefix,
	EXTERNAL_PREFIX,
	externalUrlOf,
	GATEWAY_PREFIX,
	GOOGLE_HOSTS,
	gatewayHost,
	gatewayPathOf,
	loaderPath,
	SGTM_PREFIX,
	sgtmPathOf,
} from "./paths.js";
import {
	concatBytes,
	isJavaScript,
	rebuildResponse,
	gatewayHeaders,
	geoOf,
	rewriteGtmHosts,
	upstreamHeaders,
} from "./rewrite.js";
import { renderShim } from "./shim.js";
import { callGateway, callUpstream, type UpstreamTarget } from "./upstream.js";

const encoder = new TextEncoder();

const LOADER_TIMEOUT = Duration.seconds(10);
const REQUEST_TIMEOUT = Duration.seconds(5);
const CACHE_TTL_SECONDS = 300;

/** sGTM did not answer in time or could not be reached. */
export class UpstreamUnavailable extends Schema.TaggedError<UpstreamUnavailable>()(
	"UpstreamUnavailable",
	{ reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

/** The encoded path segment is not a token the shim issued, or not a path under the sGTM prefix. */
export class InvalidToken extends Schema.TaggedError<InvalidToken>()("InvalidToken", {}) {}

/** sGTM, reached through a binding or a base URL. */
export interface SgtmClient {
	readonly fetch: (path: string, init: RequestInit) => Effect.Effect<Response, UpstreamUnavailable>;
}

/** The configured sGTM; without it the loader is empty and the prefix answers 404. */
export class Sgtm extends Context.Service<Sgtm, { readonly client: Option.Option<SgtmClient> }>()(
	"@numoteq/analytics-kit-kit/sgtm",
) {
	static layer(target: UpstreamTarget | undefined): Layer.Layer<Sgtm> {
		return Layer.succeed(Sgtm, {
			client: Option.fromNullishOr(target).pipe(
				Option.map((upstream): SgtmClient => ({
					fetch: (path, init) =>
						Effect.tryPromise({
							try: (signal) => callUpstream(upstream, path, { ...init, signal }),
							catch: (cause) => new UpstreamUnavailable({ reason: "sgtm fetch failed", cause }),
						}),
				})),
			),
		});
	}
}

/**
 * Google over HTTPS: the tag gateway for advertisers (`https://<gtm-id>.fps.goog`), which serves
 * the container in gateway mode and takes the requests built under the gateway prefix, and the
 * Google measurement hosts the gateway does not route. An optional override routes both to
 * `<base>/<original host><path>` (for tests and labs).
 */
export class Gateway extends Context.Service<
	Gateway,
	{
		readonly fetch: (
			host: string,
			path: string,
			init: RequestInit,
		) => Effect.Effect<Response, UpstreamUnavailable>;
	}
>()("@numoteq/analytics-kit-kit/gateway") {
	static layer(target: UpstreamTarget | undefined, disabled = false): Layer.Layer<Gateway> {
		return Layer.succeed(Gateway, {
			fetch: (host, path, init) =>
				disabled
					? Effect.fail(new UpstreamUnavailable({ reason: "google upstream is invalid" }))
					: Effect.tryPromise({
							try: (signal) => callGateway(target, host, path, { ...init, signal }),
							catch: (cause) => new UpstreamUnavailable({ reason: "gateway fetch failed", cause }),
						}),
		});
	}
	static readonly live: Layer.Layer<Gateway> = Gateway.layer(undefined);
}

/** Shared cache for the assembled loader. */
export class ResponseCache extends Context.Service<
	ResponseCache,
	{
		readonly get: (key: string) => Effect.Effect<Option.Option<Response>>;
		readonly put: (key: string, response: Response) => Effect.Effect<void>;
	}
>()("@numoteq/analytics-kit-kit/response-cache") {
	/** The Workers Cache API; a no-op where it does not exist. Failures only cost a cache miss. */
	static readonly workers: Layer.Layer<ResponseCache> = Layer.sync(ResponseCache, () => {
		const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
		return {
			get: (key) =>
				cache
					? Effect.tryPromise(() => cache.match(key)).pipe(
							Effect.map(Option.fromNullishOr),
							Effect.orElseSucceed(() => Option.none()),
						)
					: Effect.succeedNone,
			put: (key, response) =>
				cache ? Effect.tryPromise(() => cache.put(key, response)).pipe(Effect.ignore) : Effect.void,
		};
	});
}

export type Route = "loader" | "encoded" | "denied";

/** Which of the proxy's paths `url` is, or `null` when the request belongs to the site. */
export function routeOf(url: URL): Route | null {
	if (url.pathname === loaderPath(url.host)) return "loader";
	if (url.pathname.startsWith(encodedPrefix(url.host))) return "encoded";
	for (const prefix of [SGTM_PREFIX, GATEWAY_PREFIX, EXTERNAL_PREFIX]) {
		if (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)) return "denied";
	}
	return null;
}

const empty = (status: number) => new Response(null, { status });

/** Longest first, so a host is never rewritten inside a longer one that contains it. */
const GOOGLE_HOST_NAMES = Object.keys(GOOGLE_HOSTS).toSorted((a, b) => b.length - a.length);

/**
 * A Google host's answer as the browser may see it on the site: its cookies belong to Google's
 * domains and are dropped, and a redirect to another allowed Google URL stays first-party, encoded
 * like every other request.
 */
function externalAnswer(answer: Response, site: URL): Response {
	const headers = new Headers(answer.headers);
	headers.delete("set-cookie");
	const location = answer.headers.get("location");
	if (location !== null) {
		try {
			const next = new URL(location, "https://invalid.invalid");
			const target = `${EXTERNAL_PREFIX}/${next.host}${next.pathname}${next.search}`;
			if (externalUrlOf(target) !== null) {
				const token = encodeToken(target, crypto.getRandomValues(new Uint8Array(4)));
				headers.set("location", `${site.origin}${encodedPrefix(site.host)}${token}`);
			}
		} catch {
			// An unparsable location passes as it is.
		}
	}
	return new Response(answer.body, {
		status: answer.status,
		statusText: answer.statusText,
		headers,
	});
}

/** Without sGTM the loader is an empty script, so pages load quietly. */
const emptyLoader = () =>
	new Response("", {
		headers: {
			"content-type": "application/javascript; charset=utf-8",
			"cache-control": "no-store",
		},
	});

const timeout = (duration: Duration.Duration) =>
	Effect.timeoutOrElse({
		duration,
		orElse: () => Effect.fail(new UpstreamUnavailable({ reason: "timeout" })),
	});

const readBody = (response: Response) =>
	Effect.tryPromise({
		try: () => response.arrayBuffer().then((buffer) => new Uint8Array(buffer)),
		catch: (cause) => new UpstreamUnavailable({ reason: "body read failed", cause }),
	});

/** Rewrites script hosts so the container loads its dependencies first-party; `shim` goes in front. */
const rewriteScript = (
	request: Request,
	response: Response,
	options: { shim?: string; cache?: boolean } = {},
) =>
	readBody(response).pipe(
		Effect.map((bytes) => {
			const url = new URL(request.url);
			const body = rewriteGtmHosts(
				bytes,
				{ origin: url.origin, host: url.host, prefix: GATEWAY_PREFIX },
				{ prefix: EXTERNAL_PREFIX, hosts: GOOGLE_HOST_NAMES },
			);
			if (options.shim === undefined) return rebuildResponse(response, body);
			return rebuildResponse(response, concatBytes([encoder.encode(options.shim), body]), {
				"content-type": "application/javascript; charset=utf-8",
				// A server-side preview must not be cached by anything, the Cache API nor an edge.
				"cache-control":
					options.cache === false ? "no-store" : `public, max-age=${CACHE_TTL_SECONDS}`,
				...(options.cache === false ? { vary: "x-gtm-server-preview" } : {}),
			});
		}),
	);

/**
 * gtm.js from the gateway, with the shim in front. Retried, because loading it twice is harmless;
 * cached per country and region, which the gateway writes into the container, unless the request
 * is a server-side preview or the gateway sets cookies on it.
 */
const serveLoader = Effect.fn("analytics.loader")(function* (
	request: Request,
	clientIp: string | undefined,
) {
	const { gtmId } = yield* ProxyConfig;
	const cache = yield* ResponseCache;
	const gateway = yield* Gateway;

	// Without sGTM nothing would receive the container's hits, so the loader stays empty.
	const upstream = Option.getOrUndefined((yield* Sgtm).client);
	if (gtmId === undefined || upstream === undefined) return emptyLoader();

	const url = new URL(request.url);
	const geo = geoOf(request);
	const key = new URL(
		`${url.pathname}?geo=${encodeURIComponent(`${geo.country ?? ""}-${geo.region ?? ""}`)}`,
		url,
	).href;
	const cacheable = !request.headers.has("x-gtm-server-preview");

	if (cacheable) {
		const cached = yield* cache.get(key);
		if (Option.isSome(cached)) {
			yield* Effect.annotateCurrentSpan("analytics.cache", "hit");
			return cached.value;
		}
	}

	const loader = yield* Effect.gen(function* () {
		const answer = yield* gateway
			.fetch(gatewayHost(gtmId), `${GATEWAY_PREFIX}/gtm.js?id=${encodeURIComponent(gtmId)}`, {
				headers: gatewayHeaders(request, clientIp),
				redirect: "manual",
			})
			.pipe(
				Effect.filterOrFail(
					(response) => response.status < 500,
					(response) => new UpstreamUnavailable({ reason: `HTTP ${response.status}` }),
				),
			);
		if (!answer.ok || !isJavaScript(answer)) return answer;
		return yield* rewriteScript(request, answer, {
			shim: renderShim(encodedPrefix(url.host)),
			cache: cacheable,
		});
	}).pipe(
		// The timeout covers the body read too, not just the response headers.
		timeout(LOADER_TIMEOUT),
		Effect.retry({ times: 2, schedule: Schedule.exponential("200 millis") }),
	);

	if (cacheable && loader.ok && isJavaScript(loader) && !loader.headers.has("set-cookie")) {
		yield* Effect.annotateCurrentSpan("analytics.cache", "miss");
		yield* cache.put(key, loader.clone());
	}
	return loader;
});

/** A decoded browser request, forwarded once: retrying a hit could count it twice. */
const forwardEncoded = Effect.fn("analytics.forward")(function* (
	request: Request,
	clientIp: string | undefined,
) {
	const url = new URL(request.url);
	const target = decodeToken(url.pathname.slice(encodedPrefix(url.host).length));
	if (target === null) return yield* new InvalidToken();

	const sgtmPath = sgtmPathOf(target);
	const gatewayPath = sgtmPath === null ? gatewayPathOf(target) : null;
	const externalUrl = sgtmPath === null && gatewayPath === null ? externalUrlOf(target) : null;
	if (sgtmPath === null && gatewayPath === null && externalUrl === null) {
		return yield* new InvalidToken();
	}

	const { gtmId } = yield* ProxyConfig;
	const gateway = yield* Gateway;
	const upstream = Option.getOrUndefined((yield* Sgtm).client);
	if (upstream === undefined || (gatewayPath !== null && gtmId === undefined)) return empty(404);

	const hasBody = request.method !== "GET" && request.method !== "HEAD";
	const body = hasBody
		? yield* Effect.tryPromise({
				try: () => request.arrayBuffer().then((buffer) => new Uint8Array(buffer)),
				catch: (cause) => new UpstreamUnavailable({ reason: "body read failed", cause }),
			})
		: undefined;
	// The hit carries the visitor's consent in `gcs`, the same value sGTM reads.
	const consent = consentOfHit(target, body);

	return yield* Effect.gen(function* () {
		const init = { method: request.method, body: body ?? null, redirect: "manual" as const };
		if (externalUrl !== null) {
			// Google's own hosts get no cookies of the site; they never did before the proxy either.
			const headers = gatewayHeaders(request, clientIp);
			headers.delete("cookie");
			const answer = yield* gateway.fetch(
				externalUrl.host,
				`${externalUrl.pathname}${externalUrl.search}`,
				{ ...init, headers },
			);
			const response =
				answer.ok && isJavaScript(answer) ? yield* rewriteScript(request, answer) : answer;
			return externalAnswer(response, url);
		}
		const answer =
			sgtmPath !== null
				? yield* upstream.fetch(sgtmPath, {
						...init,
						headers: upstreamHeaders(request, clientIp),
					})
				: yield* gateway.fetch(gatewayHost(gtmId!), gatewayPath!, {
						...init,
						headers: gatewayHeaders(request, clientIp),
					});
		// Scripts the container loads itself, such as gtag.js, need their hosts rewritten too.
		const response =
			answer.ok && isJavaScript(answer) ? yield* rewriteScript(request, answer) : answer;
		return expireUnconsentedCookies(response, request, consent);
	}).pipe(timeout(REQUEST_TIMEOUT));
});

/**
 * Answers the loader, encoded requests and everything else under the sGTM prefix (404: the shim
 * never sends plain data requests). `None` means the request belongs to the site.
 */
export const handle = (request: Request) => {
	const route = routeOf(new URL(request.url));
	if (route === null) return Effect.succeedNone;
	const clientIp = request.headers.get("cf-connecting-ip") ?? undefined;

	const routed: Effect.Effect<
		Response,
		UpstreamUnavailable | InvalidToken,
		ProxyConfig | Sgtm | Gateway | ResponseCache
	> =
		route === "loader"
			? serveLoader(request, clientIp)
			: route === "encoded"
				? forwardEncoded(request, clientIp)
				: Effect.succeed(empty(404));

	return routed.pipe(
		Effect.catchTags({
			InvalidToken: () => Effect.succeed(empty(400)),
			UpstreamUnavailable: (error) =>
				Effect.logWarning(`analytics upstream unavailable: ${error.reason}`).pipe(
					Effect.annotateLogs({
						route,
						cause: error.cause === undefined ? undefined : String(error.cause),
					}),
					Effect.as(empty(502)),
				),
		}),
		Effect.map(Option.some),
		Effect.withSpan("analytics.request", { attributes: { "analytics.route": route } }),
	);
};
