import type { APIRoute } from "astro";
import { Effect, Layer, Logger, ManagedRuntime, type Scope } from "effect";
import { HttpEffect, type HttpServerRequest, type HttpServerResponse } from "effect/http";

import { MediaStorage } from "./platform.js";

type App<E, R> = Effect.Effect<
	HttpServerResponse.HttpServerResponse,
	E,
	R | MediaStorage | HttpServerRequest.HttpServerRequest | Scope.Scope
>;

/**
 * Where a module meets Astro: one runtime per module instance, its layer built once per isolate on
 * first use. Routes answer through Effect's web handler, with the request's media storage, and
 * layout helpers run on the same layer.
 */
export function astroRuntime<R>(services: Layer.Layer<R>) {
	// Each level on its console method: Workers Logs files a console.error as an error, and local
	// previews print warnings and errors but not console.log.
	const layer = Layer.merge(
		services,
		Logger.layer([Logger.withLeveledConsole(Logger.formatSimple)]),
	);
	const runtime = ManagedRuntime.make(layer);
	return {
		run: <A, E>(effect: Effect.Effect<A, E, R>): Promise<A> => runtime.runPromise(effect),
		route: <E>(app: App<E, R>): APIRoute => {
			const { handler } = HttpEffect.toWebHandlerLayer(app, layer, { memoMap: runtime.memoMap });
			return ({ request, locals }) => handler(request, MediaStorage.fromLocals(locals));
		},
	};
}
