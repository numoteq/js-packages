import { env, waitUntil } from "cloudflare:workers";
import {
	Cache,
	ConfigProvider,
	Context,
	Duration,
	Effect,
	Exit,
	Layer,
	Option,
	Schema,
} from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

/** Config read from the Worker's bindings and secrets. */
export const workerConfig = ConfigProvider.layer(ConfigProvider.fromUnknown(env));

/** A built file could not be read through the static assets binding. */
export class AssetUnavailable extends Schema.TaggedError<AssetUnavailable>()(
	"EmdashKit.AssetUnavailable",
	{ path: Schema.String, status: Schema.Number },
) {}

interface AssetsBinding {
	readonly fetch: (request: URL) => Promise<Response>;
}

/**
 * The site's built files, read through the `ASSETS` binding: a Worker fetching its own hostname
 * does not reach them (Cloudflare answers 522). The binding matches the pathname only, so the host
 * is a placeholder. A file read once stays in memory for the isolate; a failed read is not kept.
 */
export class Assets extends Context.Service<
	Assets,
	{ readonly read: (path: string) => Effect.Effect<Uint8Array, AssetUnavailable> }
>()("@numoteq/emdash-kit/assets") {
	static readonly layer: Layer.Layer<Assets> = Layer.effect(
		Assets,
		Effect.gen(function* () {
			const binding = env.ASSETS as AssetsBinding | undefined;
			const fetchAsset = (path: string) =>
				Effect.gen(function* () {
					if (!binding) return yield* new AssetUnavailable({ path, status: 0 });
					const response = yield* Effect.promise(() =>
						binding.fetch(new URL(path, "https://assets.local")),
					);
					if (!response.ok) return yield* new AssetUnavailable({ path, status: response.status });
					return new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()));
				});
			const files = yield* Cache.makeWith(fetchAsset, {
				capacity: 128,
				timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
			});
			return { read: (path) => Cache.get(files, path) };
		}),
	);
}

/**
 * Takumi rejected a render. Without this the rejection would be a defect: a 500 with nothing
 * logged.
 */
export class RenderFailed extends Schema.TaggedError<RenderFailed>()("EmdashKit.RenderFailed", {
	what: Schema.String,
	cause: Schema.Defect(),
}) {}

/** Runs a Takumi render or measure, failing with `RenderFailed` instead of dying. */
export const takumi = <A>(what: string, run: () => Promise<A>) =>
	Effect.tryPromise({ try: run, catch: (cause) => new RenderFailed({ what, cause }) });

/** The message of a failure's cause, for a log line. */
export const causeMessage = (cause: unknown) =>
	cause instanceof Error ? cause.message : String(cause);

/** A media file could not be read from EmDash's storage. */
export class MediaUnavailable extends Schema.TaggedError<MediaUnavailable>()(
	"EmdashKit.MediaUnavailable",
	{ key: Schema.String, cause: Schema.Defect() },
) {}

interface StorageLike {
	readonly download: (key: string) => Promise<{ readonly body: ReadableStream<Uint8Array> }>;
}

/** EmDash's media storage of the current request (R2 or whatever the site configured). */
export class MediaStorage extends Context.Service<
	MediaStorage,
	{ readonly read: (key: string) => Effect.Effect<Uint8Array, MediaUnavailable> }
>()("@numoteq/emdash-kit/media-storage") {
	static fromLocals(locals: unknown): Context.Context<MediaStorage> {
		const storage = (locals as { emdash?: { storage?: StorageLike | null } }).emdash?.storage;
		return Context.make(MediaStorage, {
			read: (key) =>
				Effect.tryPromise({
					try: async () => {
						if (!storage) throw new Error("EmDash has no media storage on this request");
						const file = await storage.download(key);
						return new Uint8Array(await new Response(file.body).arrayBuffer());
					},
					catch: (cause) => new MediaUnavailable({ key, cause }),
				}),
		});
	}
}

/** One year: the response's URL carries its version, so its content never changes. */
export const IMMUTABLE = "public, max-age=31536000, immutable";
/** A day, for a URL without a version (`/favicon.ico`). */
export const ONE_DAY = "public, max-age=86400";
/**
 * A minute, for a URL that carries another version than the one that answers. Cloudflare can serve
 * two Worker versions side by side: every deploy takes seconds to reach all locations, and a gradual
 * one splits the traffic for as long as it is set to. So a page of the new version can link a URL
 * that the earlier version answers with its own drawing, and a longer cache would keep that drawing
 * under the new URL. A minute still spares a render for each request to an old URL.
 */
export const ONE_MINUTE = "public, max-age=60";

/**
 * Serves a GET from the colo's edge cache, or answers it and stores a successful answer there. The
 * Cache API keeps a response for as long as its own `Cache-Control` says.
 */
export const edgeCached = <E, R>(
	app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<
	HttpServerResponse.HttpServerResponse,
	E,
	R | HttpServerRequest.HttpServerRequest
> =>
	Effect.gen(function* () {
		const request = yield* HttpServerRequest.HttpServerRequest;
		const key = request.source as Request;
		const cache = caches.default;
		// A failed lookup only costs a miss.
		const hit = yield* Effect.tryPromise(() => cache.match(key)).pipe(
			Effect.map(Option.fromNullishOr),
			Effect.orElseSucceed(() => Option.none<Response>()),
		);
		if (Option.isSome(hit)) return HttpServerResponse.fromWeb(hit.value);
		const response = yield* app;
		if (response.status === 200) {
			waitUntil(cache.put(key, HttpServerResponse.toWeb(response)).catch(() => undefined));
		}
		return response;
	});

export const notFound = () => HttpServerResponse.empty({ status: 404 });
