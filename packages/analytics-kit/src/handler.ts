import { Context, Duration, Effect, Layer, Option, Result, Schedule, Schema } from "effect";

import { decodeToken } from "./codec.js";
import { ProxyConfig } from "./config.js";
import { consentOfHit, expireUnconsentedCookies, gcsOfHit, keepCookiesInScope } from "./cookies.js";
import { describeCause, FailureLog, type UpstreamPath } from "./failures.js";
import {
	encodedPrefix,
	GATEWAY_PREFIX,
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
	relayResponse,
	rewriteGtmHosts,
	scriptHeaders,
	upstreamHeaders,
} from "./rewrite.js";
import { renderShim } from "./shim.js";
import { callGateway, callUpstream, type UpstreamTarget } from "./upstream.js";

const encoder = new TextEncoder();

const LOADER_TIMEOUT = Duration.seconds(10);
const REQUEST_TIMEOUT = Duration.seconds(5);
/**
 * How long the assembled loader is reused, in the Cache API and in the browser alike: a published
 * container reaches everyone within 5 minutes, and the pages of one visit do not load it again.
 */
const LOADER_CACHE_CONTROL = "public, max-age=300";

/** sGTM did not answer in time or could not be reached. */
export class UpstreamUnavailable extends Schema.TaggedError<UpstreamUnavailable>()(
	"UpstreamUnavailable",
	{
		reason: Schema.String,
		status: Schema.optional(Schema.Number),
		cause: Schema.optional(Schema.Defect()),
	},
) {}

/**
 * Not a request the shim could have sent: a bad token, a path it never encodes, a navigation, or a
 * body the browser did not finish.
 */
export class InvalidToken extends Schema.TaggedError<InvalidToken>()("InvalidToken", {}) {}

/** sGTM, reached through a binding or a base URL. */
export interface SgtmClient {
	readonly fetch: (path: string, init: RequestInit) => Effect.Effect<Response, UpstreamUnavailable>;
}

/** The configured sGTM; without it the loader is empty and the prefix answers 404. */
export class Sgtm extends Context.Service<Sgtm, { readonly client: Option.Option<SgtmClient> }>()(
	"@numoteq/analytics-kit/sgtm",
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
 * Google's tag gateway for advertisers (`https://<gtm-id>.fps.goog`), which serves the container in
 * gateway mode and takes the requests built under the gateway prefix. An optional override routes
 * it to `<base>/<original host><path>` (for tests and labs).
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
>()("@numoteq/analytics-kit/gateway") {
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
>()("@numoteq/analytics-kit/response-cache") {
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
	for (const prefix of [SGTM_PREFIX, GATEWAY_PREFIX]) {
		if (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)) return "denied";
	}
	return null;
}

const empty = (status: number) => new Response(null, { status });

/** Where a browser renders the answer as a page. The shim never sends such a request. */
const DOCUMENT_DESTINATIONS = new Set([
	"document",
	"embed",
	"fencedframe",
	"frame",
	"iframe",
	"object",
]);

/** Whether somebody opened the URL, or framed it, instead of the container requesting it. */
function isNavigation(request: Request): boolean {
	return (
		request.headers.get("sec-fetch-mode") === "navigate" ||
		DOCUMENT_DESTINATIONS.has(request.headers.get("sec-fetch-dest") ?? "")
	);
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
			const body = rewriteGtmHosts(bytes, {
				origin: url.origin,
				host: url.host,
				prefix: GATEWAY_PREFIX,
			});
			if (options.shim === undefined) return rebuildResponse(response, body);
			return rebuildResponse(response, concatBytes([encoder.encode(options.shim), body]), {
				"content-type": "application/javascript; charset=utf-8",
				// A server-side preview must not be cached by anything, the Cache API nor an edge.
				"cache-control": options.cache === false ? "no-store" : LOADER_CACHE_CONTROL,
				...(options.cache === false ? { vary: "x-gtm-server-preview" } : {}),
			});
		}),
	);

/**
 * The answer of an upstream, or `502` when none came, with a logged line for every failure. The
 * duration covers everything the visitor waited for, retries included.
 */
const observed = <R>(path: UpstreamPath, work: Effect.Effect<Response, UpstreamUnavailable, R>) =>
	Effect.gen(function* () {
		const failures = yield* FailureLog;
		const [duration, result] = yield* Effect.timed(Effect.result(work));
		if (Result.isSuccess(result)) {
			const { status } = result.success;
			if (status >= 400) yield* failures.report({ path, status, duration });
			return result.success;
		}
		const { reason, status, cause } = result.failure;
		yield* failures.report({
			path,
			status: status ?? (reason === "timeout" ? "timeout" : "unreachable"),
			duration,
			reason: cause === undefined ? reason : `${reason}: ${describeCause(cause)}`,
		});
		return empty(502);
	});

/**
 * A cached loader for the browser. Cloudflare raises the `max-age` of what the Cache API returns to
 * the zone's Browser Cache TTL, 4 hours by default, so ours is set again.
 */
function fromCache(cached: Response): Response {
	const headers = new Headers(cached.headers);
	headers.set("cache-control", LOADER_CACHE_CONTROL);
	return new Response(cached.body, { status: cached.status, headers });
}

/**
 * gtm.js from the gateway, with the shim in front. Retried, because loading it twice is harmless;
 * cached per country and region, which the gateway writes into the container, unless the request
 * is a server-side preview or the gateway sets cookies on it.
 */
const serveLoader = Effect.fn("analytics.loader")(function* (request: Request) {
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
			return fromCache(cached.value);
		}
	}

	const assemble = Effect.gen(function* () {
		const answer = yield* gateway
			.fetch(gatewayHost(gtmId), `${GATEWAY_PREFIX}/gtm.js?id=${encodeURIComponent(gtmId)}`, {
				headers: scriptHeaders(request),
				redirect: "manual",
			})
			.pipe(
				// Now and then the gateway sends to Google's own address instead of answering. A browser
				// that followed would leave the site's domain, or a blocker would stop it.
				Effect.filterOrFail(
					({ status }) => status < 300 || (status >= 400 && status < 500),
					({ status }) => new UpstreamUnavailable({ reason: `HTTP ${status}`, status }),
				),
			);
		if (!answer.ok || !isJavaScript(answer)) return relayResponse(answer);
		return yield* rewriteScript(request, answer, {
			shim: renderShim(encodedPrefix(url.host)),
			cache: cacheable,
		});
	}).pipe(
		// The timeout covers the body read too, not just the response headers.
		timeout(LOADER_TIMEOUT),
		Effect.retry({ times: 2, schedule: Schedule.exponential("200 millis") }),
	);
	const loader = yield* observed("loader", assemble);

	if (cacheable && loader.ok && isJavaScript(loader) && !loader.headers.has("set-cookie")) {
		yield* Effect.annotateCurrentSpan("analytics.cache", "miss");
		yield* cache.put(key, loader.clone());
	}
	return loader;
});

/**
 * A decoded browser request, forwarded once: retrying a hit could count it twice. sGTM gets every
 * hit whole and decides by the consent in it. The gateway is Google itself, with nobody of ours
 * behind it to decide, so a hit that denies `ad_storage` stops here, and a request without consent
 * in it (a script) says nothing about the visitor.
 */
const forwardEncoded = Effect.fn("analytics.forward")(function* (
	request: Request,
	clientIp: string | undefined,
) {
	if (isNavigation(request)) return yield* new InvalidToken();
	const url = new URL(request.url);
	const target = decodeToken(url.pathname.slice(encodedPrefix(url.host).length));
	if (target === null) return yield* new InvalidToken();

	const sgtmPath = sgtmPathOf(target);
	const gatewayPath = sgtmPath === null ? gatewayPathOf(target) : null;
	if (sgtmPath === null && gatewayPath === null) return yield* new InvalidToken();

	const { gtmId, cookieScope } = yield* ProxyConfig;
	const gateway = yield* Gateway;
	const upstream = Option.getOrUndefined((yield* Sgtm).client);
	if (upstream === undefined || (gatewayPath !== null && gtmId === undefined)) return empty(404);

	const hasBody = request.method !== "GET" && request.method !== "HEAD";
	const body = hasBody
		? yield* Effect.tryPromise({
				try: () => request.arrayBuffer().then((buffer) => new Uint8Array(buffer)),
				catch: () => new InvalidToken(),
			})
		: undefined;
	// The hit carries the visitor's consent in `gcs`, the same value sGTM reads.
	const consent = consentOfHit(target, body);
	const cleaned = (response: Response) =>
		expireUnconsentedCookies(
			keepCookiesInScope(response, request, cookieScope),
			request,
			consent,
			cookieScope,
		);
	if (gatewayPath !== null && consent.marketing === false) return cleaned(empty(204));

	const forward = Effect.gen(function* () {
		const init = { method: request.method, body: body ?? null, redirect: "manual" as const };
		const answer =
			sgtmPath !== null
				? yield* upstream.fetch(sgtmPath, {
						...init,
						headers: upstreamHeaders(request, clientIp),
					})
				: yield* gateway.fetch(gatewayHost(gtmId!), gatewayPath!, {
						...init,
						headers:
							gcsOfHit(target, body) === null
								? scriptHeaders(request)
								: gatewayHeaders(request, clientIp),
					});
		// Scripts the container loads itself, such as gtag.js, need their hosts rewritten too.
		return answer.ok && isJavaScript(answer)
			? yield* rewriteScript(request, answer)
			: relayResponse(answer);
	}).pipe(timeout(REQUEST_TIMEOUT));
	return cleaned(yield* observed(sgtmPath !== null ? "sgtm" : "gateway", forward));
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
		InvalidToken,
		ProxyConfig | Sgtm | Gateway | ResponseCache | FailureLog
	> =
		route === "loader"
			? serveLoader(request)
			: route === "encoded"
				? forwardEncoded(request, clientIp)
				: Effect.succeed(empty(404));

	return routed.pipe(
		Effect.catchTag("InvalidToken", () => Effect.succeed(empty(400))),
		Effect.map(Option.some),
		Effect.withSpan("analytics.request", { attributes: { "analytics.route": route } }),
	);
};
