import type { SignedText } from "./text.js";

/** c15t's record of a visitor's decisions, as far as this module reads it. */
interface Consent {
	readonly subject: { readonly subjectId?: string | undefined } | null;
	readonly explicitChoice: {
		readonly categories: {
			readonly [category: string]:
				| { readonly value: boolean; readonly confirmedAt: number }
				| undefined;
		};
	} | null;
}

interface ChoiceRecorded {
	readonly snapshot: Consent;
	readonly actionAt: number;
	readonly consentAction: string;
	readonly uiSource?: string | null | undefined;
}

/** A choice as the browser sends it. */
export interface SentChoice {
	readonly subject: string;
	/** The browser's clock. */
	readonly givenAt: number;
	/** c15t's `all`, `necessary` or `custom`; `earlier` for a choice from before the records. */
	readonly action: string;
	readonly surface: string;
	readonly choice: Readonly<Record<string, boolean>>;
	readonly text?: SignedText | undefined;
}

const ENDPOINT = "/_emdash/api/plugins/visitor-choices/add";
// The same names as in index.ts and text.ts, whose modules do not belong in the browser.
const TEXT_ELEMENT = "visitor-choice-text";
/** In localStorage: the time of the newest choice handed over, and one entry per unsent choice. */
const NEWEST = "visitor-choices";
const UNSENT = `${NEWEST}:`;
const KEEP_UNSENT_MS = 30 * 86_400_000;

const keyOf = ({ subject, givenAt }: SentChoice) => `${UNSENT}${subject}:${givenAt}`;

/** Our fault must not reach c15t, whose banner is waiting for the callback to return. */
function contained<A extends unknown[]>(work: (...args: A) => unknown) {
	return async (...args: A): Promise<void> => {
		try {
			await work(...args);
		} catch (error) {
			console.error("The record of the cookie choice failed:", error);
		}
	};
}

/** Without the text, the choice is still worth a record. */
function shownText(): SignedText | undefined {
	try {
		return JSON.parse(document.getElementById(TEXT_ELEMENT)?.textContent || "null") ?? undefined;
	} catch {
		return undefined;
	}
}

const decisions = (consent: Consent) =>
	Object.entries(consent.explicitChoice?.categories ?? {}).flatMap(([category, decision]) =>
		decision ? [{ category, ...decision }] : [],
	);
const choiceOf = (consent: Consent) =>
	Object.fromEntries(decisions(consent).map(({ category, value }) => [category, value]));

/**
 * Each choice has a storage entry of its own, so two tabs never overwrite each other's. Sending one
 * twice changes nothing on the server.
 */
function keep(choice: SentChoice) {
	try {
		localStorage.setItem(keyOf(choice), JSON.stringify({ ...choice, keptAt: Date.now() }));
		localStorage.setItem(NEWEST, String(choice.givenAt));
	} catch {
		// Storage is off or full: the choice is sent once and has no second try.
	}
}

function forget(key: string) {
	try {
		localStorage.removeItem(key);
	} catch {
		// Storage that is off has nothing to forget.
	}
}

/** Sends one choice; false when the server could not be reached at all. */
async function send(choice: SentChoice): Promise<boolean> {
	// `keepalive`: c15t reloads the page after a withdrawal and the request has to outlive it.
	const response = await fetch(ENDPOINT, {
		method: "POST",
		keepalive: true,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(choice),
	}).catch(() => null);
	if (!response) return false;
	// The server will never take a malformed choice; after any other failure it goes again.
	const refused = response.status === 400 || response.status === 413;
	if (refused) console.error("The server refused the record of a cookie choice:", response.status);
	if (response.ok || refused) forget(keyOf(choice));
	// Chromium keeps a `keepalive` request open until its answer is read, and a page with an open
	// request never counts as idle for the tools that wait for that.
	await response.arrayBuffer().catch(() => null);
	return true;
}

/** A choice c15t remembers that was never handed over: made before the site kept records. */
function earlierChoice(consent: Consent | undefined): SentChoice | undefined {
	const subject = consent?.subject?.subjectId;
	if (!consent || !subject) return undefined;
	const givenAt = Math.max(0, ...decisions(consent).map(({ confirmedAt }) => confirmedAt));
	return givenAt > Number(localStorage.getItem(NEWEST))
		? { subject, givenAt, action: "earlier", surface: "none", choice: choiceOf(consent) }
		: undefined;
}

/**
 * The month counts from the first try, not from the choice: one made before the site kept records
 * may be up to a year old.
 */
function unsent(key: string): SentChoice | undefined {
	try {
		const { keptAt, ...choice } = JSON.parse(localStorage.getItem(key)!) as SentChoice & {
			keptAt?: number;
		};
		return Date.now() - (keptAt ?? choice.givenAt) < KEEP_UNSENT_MS ? choice : undefined;
	} catch {
		return undefined;
	}
}

function hasStorage(): boolean {
	try {
		return Boolean(localStorage);
	} catch {
		return false;
	}
}

async function onPage(consent: Consent | undefined) {
	// Without storage nothing tells a choice handed over from one that was not.
	if (!hasStorage()) return;
	const earlier = earlierChoice(consent);
	if (earlier) keep(earlier);
	for (const key of Object.keys(localStorage).filter((name) => name.startsWith(UNSENT))) {
		const choice = unsent(key);
		if (!choice) forget(key);
		// oxlint-disable-next-line no-await-in-loop -- while the server is down, one request is enough
		else if (!(await send(choice))) return;
	}
}

/**
 * c15t's `callbacks` that hand every choice over to the site's own record, for the module its
 * `clientEntrypoint` names. c15t applies a choice first and nothing waits for the record: it goes
 * to localStorage and then to the server, again on the next pages until the server has it.
 *
 * @param getConsentClient c15t's own, from `c15t/astro/client`.
 */
export function recordChoices(
	getConsentClient: () => { getConsent(): Consent } | null | undefined,
) {
	const start = contained(() => onPage(getConsentClient()?.getConsent()));
	if (typeof window !== "undefined") {
		if (document.readyState === "complete") setTimeout(start);
		else addEventListener("load", () => void start(), { once: true });
	}
	return {
		onChoiceRecorded: (event: ChoiceRecorded): void =>
			void contained(({ snapshot, actionAt, consentAction, uiSource }: ChoiceRecorded) => {
				const subject = snapshot.subject?.subjectId;
				if (!subject) throw new Error("c15t gave the choice no ID");
				const choice: SentChoice = {
					subject,
					givenAt: actionAt,
					action: consentAction,
					surface: uiSource ?? "none",
					choice: choiceOf(snapshot),
					text: shownText(),
				};
				keep(choice);
				return send(choice);
			})(event),
	};
}
