---
"@numoteq/emdash-kit": minor
---

`storeNewsletterConsent()` from `@numoteq/emdash-kit/newsletter-consents` keeps the proof of every consent to a newsletter in the site's `newsletter_consents` collection: the e-mail, the exact wording, the time, the form and the page. A repeated submission stores nothing twice, and a failure leaves one log line without personal data instead of stopping the form.
