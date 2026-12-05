import type { Effect, Option } from "effect";

import type { MediaStorage, MediaUnavailable } from "./platform.js";

/**
 * An image a social image may show next to the site name, with a version that changes when the
 * image does. `@numoteq/emdash-kit/favicon` provides the admin's favicon as one.
 */
export interface IconSource {
	readonly version: Effect.Effect<Option.Option<string>>;
	readonly bytes: Effect.Effect<Option.Option<Uint8Array>, MediaUnavailable, MediaStorage>;
}
