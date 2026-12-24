import { Effect, Layer, Logger, ManagedRuntime, Option, Result } from "effect";

import { ProxyConfig, resolveOptions, type AnalyticsOptions } from "./config.js";
import { FailureLog } from "./failures.js";
import { Gateway, handle as handleRequest, ResponseCache, routeOf, Sgtm } from "./handler.js";
import {
	ServerEvents,
	promiseSender,
	resolveServerEventsOptions,
	type ServerEventsClient,
	type ServerEventsOptions,
} from "./server/send.js";

export type { AnalyticsOptions, UpstreamBinding, UpstreamInput } from "./config.js";
export {
	consentOfHit,
	expireUnconsentedCookies,
	expiredCookieHeaders,
	registrableDomain,
	storageOf,
	type CookieConsent,
	type CookieScope,
} from "./cookies.js";
export { GATEWAY_PREFIX, loaderPath, SGTM_PREFIX } from "./paths.js";
export {
	createServerEvents,
	gcsOf,
	RequestContext,
	resolveServerEventsOptions,
	ServerEventRejected,
	ServerEvents,
	ServerEventUnavailable,
} from "./server/index.js";
export type {
	Consent,
	ConsentCategory,
	ServerEvent,
	ServerEventsClient,
	ServerEventsOptions,
	ServerEventsSettings,
} from "./server/index.js";

/** The part of a Worker's `ctx` the proxy needs; Node needs none. */
export interface BackgroundContext {
	waitUntil(promise: Promise<unknown>): void;
}

/**
 * Answers the proxy's own requests; `null` means the request belongs to the site. On Workers pass
 * the `ctx`: without it the runtime may cancel a hit whose visitor has already left the page.
 */
export type ProxyHandler = (
	request: Request,
	context?: BackgroundContext,
) => Promise<Response | null>;

/** Server events as the Astro adapter configures them; the upstream comes from `sgtm`. */
export type AnalyticsServerEventsOptions = Omit<ServerEventsOptions, "upstream">;

export interface AnalyticsClientOptions extends AnalyticsOptions {
	/** Data Client settings, or `false` for a site that only proxies. */
	readonly serverEvents?: AnalyticsServerEventsOptions | false;
}

/** Both halves on one runtime: the proxy, and the sender for server-originated events. */
export interface AnalyticsClient {
	readonly handle: ProxyHandler;
	readonly send: ServerEventsClient["send"];
}

type ProxyServices = ProxyConfig | Sgtm | Gateway | ResponseCache | FailureLog;
type AnalyticsRuntime<R> = ManagedRuntime.ManagedRuntime<R, never>;

const logger = Logger.layer([Logger.consoleJson]);

/**
 * Answers the proxy's paths. A hit is forwarded even when the browser is gone, because leaving the
 * page is when many hits are sent: it ignores `request.signal`, which Workers deliver by default
 * from compatibility date 2026-11-17, and outlives the request through `waitUntil`, which works on
 * every date. The loader is worth nothing to a browser that is gone, so its work stops.
 */
const proxyHandler =
	(runtime: AnalyticsRuntime<ProxyServices>): ProxyHandler =>
	async (request, context) => {
		const response = handleRequest(request).pipe(Effect.map(Option.getOrNull));
		if (routeOf(new URL(request.url)) === "encoded") {
			const forwarded = runtime.runPromise(response);
			context?.waitUntil(forwarded);
			return await forwarded;
		}
		// The browser is gone before we started: no upstream call is worth making.
		if (request.signal.aborted) return new Response(null, { status: 204 });
		try {
			return await runtime.runPromise(response, { signal: request.signal });
		} catch (cause) {
			// The browser is gone: answer nothing and skip the work the site would render.
			if (request.signal.aborted) return new Response(null, { status: 204 });
			throw cause;
		}
	};

/**
 * The proxy and the sender on one runtime, which is what the Astro integration uses. A part with
 * missing or invalid options logs why once and turns itself off: the loader then serves an empty
 * script and the prefix answers 404, so one build serves production, previews and local development.
 */
export function createAnalytics(options: AnalyticsClientOptions): AnalyticsClient {
	const { serverEvents = {}, ...proxy } = options;
	const resolved = resolveOptions(proxy);
	const events =
		serverEvents === false
			? undefined
			: resolveServerEventsOptions({ ...serverEvents, upstream: proxy.sgtm }, "sgtm");

	const warnings = [
		...resolved.warnings,
		...(events !== undefined && Result.isFailure(events)
			? [`server events off: ${events.failure}`]
			: []),
	];
	const settings = events !== undefined && Result.isSuccess(events) ? events.success : undefined;

	const proxyLayers = Layer.mergeAll(
		ProxyConfig.layer(resolved),
		Sgtm.layer(resolved.sgtm),
		Gateway.layer(resolved.google, resolved.googleInvalid),
		ResponseCache.workers,
		FailureLog.layer,
	);
	const logWarnings = <R>(runtime: AnalyticsRuntime<R>) => {
		if (warnings.length > 0) {
			runtime.runSync(Effect.logWarning(`analytics: ${warnings.join("; ")}`));
		}
	};

	if (settings === undefined) {
		const runtime = ManagedRuntime.make(Layer.mergeAll(proxyLayers, logger));
		logWarnings(runtime);
		return { handle: proxyHandler(runtime), send: () => Promise.resolve() };
	}

	const runtime = ManagedRuntime.make(
		Layer.mergeAll(proxyLayers, ServerEvents.layer(settings), logger),
	);
	logWarnings(runtime);
	return {
		handle: proxyHandler(runtime),
		send: promiseSender(runtime),
	};
}

/** Only the proxy, for a framework that serves it itself. */
export function createProxyHandler(options: AnalyticsOptions): ProxyHandler {
	return createAnalytics({ ...options, serverEvents: false }).handle;
}
