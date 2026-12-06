---
"@numoteq/emdash-kit": minor
---

- The card's params are typed: `createSocialImage<CardParams>()` types `url()` and `route()` by the card's own interface, and the card is `(context: CardContext<CardParams>)`. `CardBuilder`, `SocialImageParams` as a record and `SocialImageInput` as a record are gone. Values are signed as given; only a param without a value (`null`, `undefined`) is left out, and a URL always exists when the key and the binding do.
- `?v=` is the ID of the deployed Worker version (`CF_VERSION_METADATA`, now required), images are cached for a day instead of a year, and a URL of an earlier deploy is drawn by the current one instead of redirecting. The `source` and `version` options are gone: what the card reads itself shows in new shares within a day, and nothing has to list it.
- `fit` measures the line height itself; its `lineHeight` option is gone.
