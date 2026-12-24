import { Effect, Result } from "effect";
import { Mac } from "effect/crypto";
import { Hex } from "effect/encoding";

import { signingKeys, signingLayer } from "../internal/signing.js";

/** c15t's wording in one language, as far as a visitor reads it in the banner and the dialog. */
interface Messages {
	readonly common: {
		readonly acceptAll: string;
		readonly rejectAll: string;
		readonly customize: string;
		readonly save: string;
	};
	readonly consentManagerDialog: { readonly title?: string | undefined };
	readonly consentTypes: {
		readonly [category: string]:
			| { readonly title?: string | undefined; readonly description?: unknown }
			| undefined;
	};
}

/** What the banner and the dialog say on this page. */
export interface ShownText {
	/** The language of the page, such as `cs`. */
	readonly language: string;
	/** The banner's title and text, and the dialog's text: plain or rich text from the CMS. */
	readonly title: unknown;
	readonly text: unknown;
	readonly dialog?: unknown;
	/** The wording c15t is configured with: `cookieConsent.i18n.messages.cs`. */
	readonly messages: Messages;
	/** The categories the visitor decides about: `cookieConsent.consentCategories`. */
	readonly categories: ReadonlyArray<string>;
	/** The label of the banner's accept button, when it is not `messages.common.acceptAll`. */
	readonly accept?: string;
}

/** The text a page showed, as its script element carries it and the browser sends it back. */
export interface SignedText {
	readonly json: string;
	readonly signature: string;
}

/** The element the browser reads the text from. */
export const TEXT_ELEMENT = "visitor-choice-text";
/** In characters. A request the browser sends while it leaves the page may have 64 kB. */
export const MAX_TEXT = 12_000;

interface Block {
	readonly children?: ReadonlyArray<{ readonly text?: string; readonly marks?: readonly string[] }>;
	readonly markDefs?: ReadonlyArray<{ readonly _key: string; readonly href?: string }>;
}

/** Rich text as the visitor reads it, with the address after each link. */
const plain = (value: unknown): string =>
	Array.isArray(value)
		? (value as Block[])
				.map(({ children, markDefs }) =>
					(children ?? [])
						.map(({ text = "", marks }) => {
							const href = markDefs?.find(({ _key: key }) => marks?.includes(key))?.href;
							return href ? `${text} (${href})` : text;
						})
						.join(""),
				)
				.filter(Boolean)
				.join("\n")
		: typeof value === "string"
			? value
			: "";

const encoder = new TextEncoder();
const keys = signingKeys("visitor-choices");
// Every call derives the keys anew, which takes a fraction of a millisecond: a page must not wait
// for what another request started and Cloudflare may have cancelled.
const run = Effect.runPromise;

const sign = Effect.fn("VisitorChoices.sign")(function* (json: string) {
	const [key] = yield* keys;
	if (!key) return undefined;
	const mac = yield* Mac.Mac;
	return Hex.encode(yield* mac.sign(key, encoder.encode(json)));
}, Effect.provide(signingLayer));

const verify = Effect.fn("VisitorChoices.verify")(function* ({ json, signature }: SignedText) {
	const tag = Hex.decode(signature);
	if (Result.isFailure(tag)) return false;
	const mac = yield* Mac.Mac;
	const valid = yield* Effect.forEach(yield* keys, (key) =>
		mac.verify(key, tag.success, encoder.encode(json)),
	);
	return valid.includes(true);
}, Effect.provide(signingLayer));

/**
 * The script element a page with the banner carries, as HTML: what the banner and the dialog say on
 * it, signed, so that a record can hold the very text the visitor saw, whatever cache the page came
 * from. Never fails: without the key, or with a text it cannot read, it is empty and the choices
 * are recorded without their text.
 */
export async function visitorChoiceText(shown: ShownText): Promise<string> {
	try {
		const { common, consentManagerDialog, consentTypes } = shown.messages;
		const json = JSON.stringify({
			language: shown.language,
			title: plain(shown.title),
			text: plain(shown.text),
			dialogTitle: consentManagerDialog.title ?? "",
			dialog: plain(shown.dialog),
			buttons: {
				accept: shown.accept ?? common.acceptAll,
				reject: common.rejectAll,
				settings: common.customize,
				save: common.save,
				acceptAll: common.acceptAll,
			},
			categories: shown.categories.map((id) => ({
				id,
				title: consentTypes[id]?.title ?? "",
				description: plain(consentTypes[id]?.description),
			})),
		});
		if (json.length > MAX_TEXT) throw new Error(`the text is over ${MAX_TEXT} characters`);
		const signature = await run(sign(json));
		if (!signature) throw new Error("EMDASH_ENCRYPTION_KEY is not set");
		const content = JSON.stringify({ json, signature } satisfies SignedText);
		return `<script type="application/json" id="${TEXT_ELEMENT}">${content.replaceAll("<", "\\u003c")}</script>`;
	} catch (error) {
		console.error("Cookie choices are recorded without the text shown:", error);
		return "";
	}
}

/** What a record refers to its text by: a hash of it, or null when this site did not sign it. */
export async function textId(signed: SignedText): Promise<string | null> {
	if (!(await run(verify(signed)))) return null;
	const hash = await crypto.subtle.digest("SHA-256", encoder.encode(signed.json));
	return Hex.encode(new Uint8Array(hash)).slice(0, 32);
}
