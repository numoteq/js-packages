import { handleContentCreate } from "emdash";
import { getDb } from "emdash/runtime";

/** The proof of one consent to a newsletter (GDPR art. 7(1)): who, to which words, when and where. */
export interface NewsletterConsent {
	/** The ID of the form's submission. Storing the same one again changes nothing. */
	readonly submissionId: string;
	readonly email: string;
	/** The form's name in the site's code. */
	readonly form: string;
	/**
	 * What the browser sent with the ticked box: the words next to it as the page showed them, and the
	 * page's path. A page opened before the form sent them has none; the consent is then not stored.
	 */
	readonly shown: { readonly wording: string; readonly page: string } | undefined;
}

/**
 * Stores a given consent in the site's `newsletter_consents` collection and says whether it is there.
 * It never throws: a form goes on without the record, and one log line without personal data names
 * the submission.
 */
export async function storeNewsletterConsent({
	submissionId,
	email,
	form,
	shown,
}: NewsletterConsent): Promise<boolean> {
	let reason = "NO_WORDING";
	try {
		if (shown) {
			const now = new Date().toISOString();
			// The slug is unique in the collection, so the database decides between two requests at once.
			const stored = await handleContentCreate(await getDb(), "newsletter_consents", {
				data: { email, wording: shown.wording, given_at: now, form, page: shown.page },
				slug: submissionId.toLowerCase(),
				status: "published",
				publishedAt: now,
			});
			if (stored.success || stored.error.code === "SLUG_CONFLICT") return true;
			reason = stored.error.code;
		}
	} catch (error) {
		// The name only: a message can quote the values.
		reason = error instanceof Error ? error.name : "UNKNOWN";
	}
	console.error(
		JSON.stringify({ message: "newsletter_consent_not_stored", form, submissionId, reason }),
	);
	return false;
}
