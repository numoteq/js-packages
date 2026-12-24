import {
	Cause,
	Context,
	Duration,
	Effect,
	Layer,
	Logger,
	ManagedRuntime,
	Result,
	Schema,
} from "effect";

import { describeCause } from "../failures.js";
import { consentedCookies } from "../rewrite.js";
import { decodePart, optionalPart, Upstream } from "../schema.js";
import { callUpstream, toTarget, type UpstreamInput, type UpstreamTarget } from "../upstream.js";
import { RequestContext, type Consent } from "./context.js";

/** The path the Stape Data Client claims in the server container. */
const DEFAULT_PATH = "/data";
const DEFAULT_TIMEOUT = Duration.seconds(5);

const ClientPath = Schema.String.check(
	Schema.makeFilter((value) => value.startsWith("/") && !value.startsWith("//"), {
		expected: "a path starting with a single /",
	}),
);

/** One server-originated event. Enrichment from the request is added by the sender. */
export interface ServerEvent {
	readonly name: string;
	readonly params?: Readonly<Record<string, unknown>> | undefined;
	/**
	 * Plain values, hashed here before they leave the Worker. The hashes are sent whatever the
	 * consent: sGTM reads it from `x-ga-gcs` and decides which tool gets them. The phone needs the
	 * international format (`+420…`); another one is left out, because no vendor could match it.
	 */
	readonly user?: { readonly email?: string; readonly phone?: string } | undefined;
	/** Defaults to the page the visitor came from (`Referer`). */
	readonly pageLocation?: string | undefined;
}

export interface ServerEventsOptions {
	/** Server-side GTM, the same binding the proxy uses. */
	readonly upstream?: UpstreamInput | undefined;
	/** Path of the Data Client. Default `/data`. */
	readonly path?: string | undefined;
	readonly timeout?: Duration.Duration | undefined;
}

/** Resolved options, what the sender needs. */
export interface ServerEventsSettings {
	readonly target: UpstreamTarget;
	readonly path: string;
	readonly timeout: Duration.Duration;
}

/** sGTM answered, but the container refused the hit (4xx/5xx): nothing downstream saw it. */
export class ServerEventRejected extends Schema.TaggedError<ServerEventRejected>()(
	"ServerEventRejected",
	{ status: Schema.Number, detail: Schema.String },
) {}

/** sGTM could not be reached or did not answer in time. */
export class ServerEventUnavailable extends Schema.TaggedError<ServerEventUnavailable>()(
	"ServerEventUnavailable",
	{ reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

/**
 * Server tags read consent from `x-ga-gcs`, the `G1` + ad + analytics triple, the same signal a
 * browser hit carries. The sender passes it as a header and as event data; missing consent counts
 * as denied.
 */
export function gcsOf(consent: Consent): string {
	return `G1${consent.marketing === true ? "1" : "0"}${consent.measurement === true ? "1" : "0"}`;
}

async function hash(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** `+420 777 123 456` or `00420…` → `+420777123456`; undefined without a country code. */
function e164Of(phone: string | undefined): string | undefined {
	const compact = phone?.replace(/[^\d+]/g, "").replace(/^00/, "+");
	return compact !== undefined && /^\+[1-9]\d{6,14}$/.test(compact) ? compact : undefined;
}

/**
 * The hashed contact as event data, SHA-256 in lowercase hex. Google and Seznam hash a phone in
 * E.164 with the `+`, Meta the digits alone, so it goes in both forms: `user_data` holds the
 * first, `meta_ph` the second, which the Meta tag of our server container reads.
 */
async function hashedUserOf(user: NonNullable<ServerEvent["user"]>) {
	const email = user.email?.trim().toLowerCase();
	const phone = e164Of(user.phone);
	const userData = {
		...(email ? { sha256_email_address: await hash(email) } : {}),
		...(phone ? { sha256_phone_number: await hash(phone) } : {}),
	};
	return {
		...(Object.keys(userData).length === 0 ? {} : { user_data: userData }),
		...(phone ? { meta_ph: await hash(phone.slice(1)) } : {}),
	};
}

/** The promise of hashes, which needs Web Crypto; a platform without it is a typed failure. */
const hashUser = (user: ServerEvent["user"]) =>
	user === undefined
		? Effect.succeed({})
		: Effect.tryPromise({
				try: () => hashedUserOf(user),
				catch: (cause) => new ServerEventUnavailable({ reason: "hashing failed", cause }),
			});

/**
 * The User-Agent of an event nobody's browser caused. Without one, `fetch` sends the runtime's own,
 * such as `node`, which Umami drops as a bot (`isbot`), and the event with it. This one passes and
 * is recognisable in the reports.
 */
const FALLBACK_USER_AGENT = "Mozilla/5.0 (compatible; numoteq-analytics-kit)";

/** What a runtime calls itself: the request came from a server, a webhook for example. */
const RUNTIME_USER_AGENT = /^(node|undici|bun|deno|cloudflare-workers)(\/|$)/i;

function userAgentOf({ userAgent }: RequestContext): string {
	const visitor = userAgent?.trim();
	return !visitor || RUNTIME_USER_AGENT.test(visitor) ? FALLBACK_USER_AGENT : visitor;
}

/**
 * Event params a hit may not carry itself: the sender alone writes the identifiers, the hashes and
 * the consent signal, so a param can neither forge consent nor send a plain e-mail.
 */
const RESERVED_PARAMS = [
	"session_id",
	"client_id",
	"user_data",
	"meta_ph",
	"_fbp",
	"_fbc",
	"ip_override",
	"user_agent",
	"x-ga-gcs",
] as const;

/**
 * The body, in the flat common event data the Data Client maps into the event model. Every
 * top-level key becomes event data. The event goes out whole whatever the consent, params and
 * hashed contact included, with the consent in `x-ga-gcs`: sGTM is the one place that decides
 * which tool gets what. Only what is read from the visitor's cookies (`client_id`, `_fbp`, `_fbc`)
 * follows the consent of the cookie here.
 */
const payloadOf = (context: RequestContext, event: ServerEvent) =>
	Effect.gen(function* () {
		const marketing = context.consent.marketing === true;
		const measurement = context.consent.measurement === true;

		const params: Record<string, unknown> = { ...event.params };
		for (const key of RESERVED_PARAMS) delete params[key];

		const pageLocation = event.pageLocation ?? context.pageLocation;
		const hashedUser = yield* hashUser(event.user);

		return {
			// The cookies of analytics storage: a stale `_ga` after a withdrawal is not consent.
			client_id: (measurement ? context.clientId : undefined) ?? crypto.randomUUID(),
			event_name: event.name,
			"x-ga-gcs": gcsOf(context.consent),
			...(pageLocation === undefined ? {} : { page_location: pageLocation }),
			...params,
			...(marketing && context.fbp !== undefined ? { _fbp: context.fbp } : {}),
			...(marketing && context.fbc !== undefined ? { _fbc: context.fbc } : {}),
			...hashedUser,
			...(context.ip === undefined ? {} : { ip_override: context.ip }),
			user_agent: userAgentOf(context),
		};
	});

/**
 * The visitor's address, browser, consent and consented cookies as headers too, the way the proxy
 * forwards a browser hit, so sGTM tags read them alike whatever the Data Client maps.
 */
function headersOf(context: RequestContext): Record<string, string> {
	const headers: Record<string, string> = {
		"content-type": "application/json",
		"x-ga-gcs": gcsOf(context.consent),
		"user-agent": userAgentOf(context),
	};
	if (context.ip !== undefined) headers["x-forwarded-for"] = context.ip;
	const cookie = consentedCookies(context.cookie, {
		analytics: context.consent.measurement === true,
		ads: context.consent.marketing === true,
	});
	if (cookie !== "") headers["cookie"] = cookie;
	return headers;
}

const timeout = (duration: Duration.Duration) =>
	Effect.timeoutOrElse({
		duration,
		orElse: () => Effect.fail(new ServerEventUnavailable({ reason: "timeout" })),
	});

/** Builds and sends one hit. Sent once: no vendor downstream deduplicates a repeated event. */
const requestOf = Effect.fn("analytics.serverEvent")(function* (
	settings: ServerEventsSettings,
	context: RequestContext,
	event: ServerEvent,
) {
	const body = yield* payloadOf(context, event);
	// The timeout covers reading a refusal's body too, not just the response headers.
	const refusal = yield* Effect.tryPromise({
		try: async (signal) => {
			const response = await callUpstream(settings.target, settings.path, {
				method: "POST",
				headers: headersOf(context),
				body: JSON.stringify(body),
				signal,
			});
			if (response.ok) return undefined;
			return { status: response.status, detail: await response.text().catch(() => "") };
		},
		catch: (cause) => new ServerEventUnavailable({ reason: "sgtm fetch failed", cause }),
	}).pipe(timeout(settings.timeout));

	if (refusal === undefined) return;
	return yield* new ServerEventRejected({
		status: refusal.status,
		detail: refusal.detail.slice(0, 200),
	});
});

/** Sends server-originated events to the Stape Data Client of our sGTM. */
export class ServerEvents extends Context.Service<
	ServerEvents,
	{
		readonly send: (
			context: RequestContext,
			event: ServerEvent,
		) => Effect.Effect<void, ServerEventRejected | ServerEventUnavailable>;
	}
>()("@numoteq/analytics-kit-kit/server-events") {
	static layer(settings: ServerEventsSettings): Layer.Layer<ServerEvents> {
		return Layer.succeed(ServerEvents, {
			send: (context, event) => requestOf(settings, context, event),
		});
	}
}

/**
 * Validates the options; the failure is a readable description of what is missing or wrong.
 * `label` names the upstream in that message: the proxy says `sgtm`, a standalone sender `upstream`.
 */
export function resolveServerEventsOptions(
	options: ServerEventsOptions = {},
	label = "upstream",
): Result.Result<ServerEventsSettings, string> {
	const upstream = decodePart(Upstream, options.upstream, label, "no event is sent");
	const path = optionalPart(ClientPath, options.path, "path", "no event is sent");

	if (Result.isFailure(upstream)) return Result.fail(upstream.failure);
	if (Result.isFailure(path)) return Result.fail(path.failure);
	return Result.succeed({
		target: toTarget(upstream.success),
		path: path.success ?? DEFAULT_PATH,
		timeout: options.timeout ?? DEFAULT_TIMEOUT,
	});
}

/** A failure as log fields, named like those of a failed browser hit. */
function outcomeOf(error: ServerEventRejected | ServerEventUnavailable) {
	if (error instanceof ServerEventRejected) return { status: error.status };
	const { reason, cause } = error;
	return {
		status: reason === "timeout" ? "timeout" : "unreachable",
		reason: cause === undefined ? reason : `${reason}: ${describeCause(cause)}`,
	};
}

/** The promise face of the sender: reads the request, sends, never throws. */
export interface ServerEventsClient {
	send(request: Request, event: ServerEvent, consent?: Consent): Promise<void>;
}

/**
 * `ServerEvents.send` for code outside Effect: reads the request, sends, logs a failure and
 * resolves. Every lost event gets its line, unlike a browser hit: it is a lead. What sGTM said is
 * left out, because it may repeat the event. Shared by `createServerEvents` and the combined client.
 */
export const promiseSender =
	(runtime: ManagedRuntime.ManagedRuntime<ServerEvents, never>): ServerEventsClient["send"] =>
	(request, event, consent) =>
		runtime.runPromise(
			ServerEvents.use((events) =>
				events.send(RequestContext.fromRequest(request, consent), event),
			).pipe(
				Effect.result,
				Effect.timed,
				Effect.flatMap(([duration, result]) =>
					Result.isSuccess(result)
						? Effect.void
						: Effect.logWarning("analytics server event dropped").pipe(
								Effect.annotateLogs({
									path: "event",
									event: event.name,
									durationMs: Math.round(Duration.toMillis(duration)),
									...outcomeOf(result.failure),
								}),
							),
				),
				Effect.catchCause((cause) =>
					Effect.logWarning(`analytics server event dropped: ${Cause.pretty(cause)}`),
				),
			),
		);

const logger = Logger.layer([Logger.consoleJson]);

/**
 * Creates the sender for code outside Effect, such as an Astro action or an API route. Without
 * an upstream it logs why once and drops events; a failed event is logged, never thrown, so a
 * page render or a form submit does not depend on analytics.
 */
export function createServerEvents(options: ServerEventsOptions = {}): ServerEventsClient {
	const resolved = resolveServerEventsOptions(options);
	if (Result.isFailure(resolved)) {
		Effect.runSync(
			Effect.logWarning(`analytics server events disabled: ${resolved.failure}`).pipe(
				Effect.provide(logger),
			),
		);
		return { send: () => Promise.resolve() };
	}

	const settings = resolved.success;
	const runtime = ManagedRuntime.make(Layer.mergeAll(ServerEvents.layer(settings), logger));
	return { send: promiseSender(runtime) };
}
