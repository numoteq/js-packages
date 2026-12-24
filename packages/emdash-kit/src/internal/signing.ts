import { Config, Effect, Layer, Option, Redacted } from "effect";
import { Kdf, Mac, SecureRandom } from "effect/crypto";

import { workerConfig } from "./platform.js";

const encoder = new TextEncoder();

/**
 * Keys for one purpose, derived (HKDF) from the site's `EMDASH_ENCRYPTION_KEY`: EmDash encrypts
 * plugin secrets with that key itself, and a signature made for one purpose means nothing for
 * another. Rotation prepends the new key, so the first one signs and all of them can verify.
 * Empty without the secret.
 */
export const signingKeys = Effect.fn("signingKeys")(function* (purpose: string) {
	const kdf = yield* Kdf.Kdf;
	const secret = yield* Config.option(Config.Redacted("EMDASH_ENCRYPTION_KEY")).pipe(
		Effect.orElseSucceed(() => Option.none()),
	);
	const secrets = Option.match(secret, {
		onNone: () => [],
		onSome: (value) => Redacted.value(value).split(",").filter(Boolean),
	});
	return yield* Effect.forEach(secrets, (each) =>
		kdf
			.derive(Kdf.hkdfSha256, encoder.encode(each), {
				salt: new Uint8Array(),
				info: encoder.encode(`@numoteq/emdash-kit/${purpose}`),
				length: 32,
			})
			.pipe(Effect.flatMap((bytes) => Mac.key(Mac.hmacSha256, bytes))),
	).pipe(Effect.orDie);
});

/** What deriving and using the keys needs. */
export const signingLayer = Layer.mergeAll(
	Kdf.layerWebCrypto,
	Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
	workerConfig,
);
