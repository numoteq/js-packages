import { Clock, Context, Duration, Effect, Layer } from "effect";

/** What the site was asking for: the container, a gateway request, or a GA4 hit. */
export type UpstreamPath = "loader" | "gateway" | "sgtm";

/** An upstream request that failed. `status` is a word when no answer came. */
export interface UpstreamFailure {
	readonly path: UpstreamPath;
	readonly status: number | "timeout" | "unreachable";
	readonly duration: Duration.Duration;
	readonly reason?: string | undefined;
}

/** A dead upstream fails every hit of every visitor; one line a minute per isolate says as much. */
const WINDOW_MS = 60_000;

/** An error as text, without the query of a URL it may name: a hit carries visitor data there. */
export function describeCause(cause: unknown): string {
	return String(cause).replace(/\?\S*/g, "?…");
}

/** Logs upstream failures: the first of its path and status at once, repeats as a count. */
export class FailureLog extends Context.Service<
	FailureLog,
	{ readonly report: (failure: UpstreamFailure) => Effect.Effect<void> }
>()("@numoteq/analytics-kit/failure-log") {
	static readonly layer: Layer.Layer<FailureLog> = Layer.sync(FailureLog, () => {
		const lines = new Map<string, { readonly until: number; suppressed: number }>();
		return {
			report: ({ path, status, duration, reason }) =>
				Effect.gen(function* () {
					const now = yield* Clock.currentTimeMillis;
					const key = `${path} ${status}`;
					const last = lines.get(key);
					if (last !== undefined && now < last.until) {
						last.suppressed += 1;
						return;
					}
					lines.set(key, { until: now + WINDOW_MS, suppressed: 0 });
					yield* Effect.logWarning("analytics upstream failed").pipe(
						Effect.annotateLogs({
							path,
							status,
							durationMs: Math.round(Duration.toMillis(duration)),
							suppressed: last?.suppressed ?? 0,
							...(reason === undefined ? {} : { reason }),
						}),
					);
				}),
		};
	});
}
