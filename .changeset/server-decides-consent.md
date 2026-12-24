---
"@numoteq/analytics-kit": major
---

Server events always carry the whole event and sGTM alone decides by consent who gets it. **Deploy the server container rules first**: `user_data` now arrives without marketing consent too, so advertising tags must fire only with `ad_storage`, and GA4, Umami and OpenPanel must drop `user_data` and `meta_ph`.

- The hashed e-mail and phone are sent whatever the consent. Cookies and what is read from them (`client_id`, `_fbp`, `_fbc`) still follow the consent.
- `user_data.sha256_phone_number` is the hash of the number with the leading `+`, as Google requires and Seznam documents; it was the hash of the digits alone, which Google cannot match.
- New `meta_ph`, the hash of the digits alone, which Meta requires. Until now the Meta tag got no phone at all: it does not read `sha256_phone_number`.
- A phone without a country code (`+` or `00`) is no longer sent.
