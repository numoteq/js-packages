# @numoteq/emdash-kit

## 0.13.0

### Minor Changes

- b38d45b: `fileBlock()` also adds the `audio` block, `/audio` in the editor: a recording picked from the Media Library, for the site's own player. The site renders it under `audio` in `blockComponents`; `AudioBlock` is its type, and `labels.audio` its texts. The page check offers it to agents.

  `images()` stores uploaded HEIC and TIFF photos as JPEG, in full resolution, turned the right way up and without the place they were taken. Nothing changes in the site's config.

## 0.12.1

### Patch Changes

- 4d12200: A cookie choice made more than 30 days before the site started to keep records is recorded too. `recordChoices()` counted the month it keeps an unsent choice for from the choice itself, so it dropped such a choice instead of sending it.

## 0.12.0

### Minor Changes

- 95411b1: `entryRetention()` takes a period for each collection: `entryRetention({ months: { messages: 24, ebook_leads: 36 } })`. One period for all of them works as before.

## 0.11.1

### Patch Changes

- 3808268: `recordChoices()` reads the server's answer. Chromium kept the request open until then, so a page that sent a choice never became idle for tools that wait for the network, such as Playwright's `networkidle`.

## 0.11.0

### Minor Changes

- a157efe: `storeNewsletterConsent()` from `@numoteq/emdash-kit/newsletter-consents` keeps the proof of every consent to a newsletter in the site's `newsletter_consents` collection: the e-mail, the exact wording, the time, the form and the page. A repeated submission stores nothing twice, and a failure leaves one log line without personal data instead of stopping the form.

## 0.10.0

### Minor Changes

- f3799a7: `page-check__draft` lists a layout block that is switched off by one of its yes/no fields, or that holds no content of its own, in `off_or_empty` with the reason, not among the faults in `does_not_show`. A frame without an address, such as one whose address the cleaning of raw HTML took away, no longer counts as shown. `page-check__rich_text` gives in `checked_on` the address that answered after the site's redirects.

  The description of `page-check__draft` changed, so an administrator has to allow the plugin's MCP tools again.

## 0.9.0

### Minor Changes

- e4a45eb: - `@numoteq/emdash-kit/visitor-choices` keeps a record of every cookie choice in the site's own database: a random ID, the time, what was allowed and the exact text the banner showed, without an IP address or browser. A choice the server did not get is sent again, an administrator finds and deletes records by the visitor's ID, and records are deleted after 4 years.
  - `@numoteq/emdash-kit/entry-retention` deletes the entries of the listed collections, such as enquiries, for good a set number of months after they were created, with their revisions and what else quotes them.

## 0.8.0

### Minor Changes

- 805fa0a: `page-check` no longer takes the content of a field no page reads for a fault of the draft. Both tools name such fields once, in `fields_not_on_page`, and the draft check leaves their content out before it counts. A field is told apart from one with a broken element by a plain paragraph put into it in memory. Blank layout blocks are no fault either.

  `page-check__rich_text` tells the elements of all places apart in four renders instead of up to 24, reads the database over the request's own connection, which sends queries made together in one round trip, and no longer tries plugin elements with made-up values, which could break the page or make the site call other services. A draft with an element that breaks the page while it is sent gets an answer instead of an internal error.

  The descriptions of both tools changed, so an administrator has to allow the plugin's MCP tools again.

## 0.7.1

### Patch Changes

- 5c3307e: `page-check__rich_text` says that an `iframe` needs the address a service gives for embedding: an ordinary page address often leaves an empty frame, which the draft check cannot see.

## 0.7.0

### Minor Changes

- b9188e5: `pageCheck()` and `pageCheckRenderer()` from `@numoteq/emdash-kit/page-check` give agents two MCP tools: `rich_text` lists what a collection's rich text can hold, with the JSON to write, and `draft` shows what the page of a draft would show and which stored elements put nothing on it.

## 0.6.1

### Patch Changes

- 994a462: A social image or icon whose `?v=` is not the version that answers is cached for a minute instead of a day. While a deploy rolls out, the earlier version can still answer a new URL, and its drawing used to stay there for a day.

## 0.6.0

### Minor Changes

- 59cd453: Add `@numoteq/emdash-kit/images`, a limit on what Cloudflare Images bills. `images()` after `emdash()` in `astro.config.mjs` leaves every image five widths, on the pages and at the image endpoint; any other size redirects to the width that covers it. The endpoint serves whole images, so crops belong to CSS.

## 0.5.0

### Minor Changes

- 98e0516: - `@numoteq/emdash-kit/file-block` adds the `file` block to the rich text editor: a document picked from the Media Library, with its name, address and size stored in the block on every save. The site renders it with its own component and can translate the editor's labels.
  - `@numoteq/emdash-kit/video` recognises YouTube and Vimeo embeds (`videoPlayer`) and serves YouTube thumbnails from the site itself (`youtubeThumbnail`), so nothing loads from those services before the visitor plays the video.

## 0.4.1

### Patch Changes

- The icons' `?v=` carries how the kit draws them, `appleTouchBackground` included, next to the favicon's media ID, so another background or a new drawing reaches past the year-long caches. Every icon URL changes once with this release. (d8c215b)

## 0.4.0

### Minor Changes

- The card's params are typed: `createSocialImage<CardParams>()` types `url()` and `route()` by the card's own interface, and the card is `(context: CardContext<CardParams>)`. `CardBuilder`, `SocialImageParams` as a record and `SocialImageInput` as a record are gone. Values are signed as given; only a param without a value (`null`, `undefined`) is left out, and a URL always exists when the key and the binding do. (b7f962a)
- `?v=` is the ID of the deployed Worker version (`CF_VERSION_METADATA`, now required), images are cached for a day instead of a year, and a URL of an earlier deploy is drawn by the current one instead of redirecting. The `source` and `version` options are gone: what the card reads itself shows in new shares within a day, and nothing has to list it. (b7f962a)
- `fit` measures the line height itself; its `lineHeight` option is gone. (b7f962a)

## 0.3.0

### Minor Changes

- The site builds its card in its own route: `socialImage.route(build)` gives the builder the signed `params`, `fit` to size a text with the site's fonts and `media` to draw an image field or a media setting, and draws the JSX it returns. The `card`, `title` and `icon` options and `GET` are gone, and the kit no longer knows what a card shows. (026d9df)
- A page signs any params its card draws: `url(params)` takes any strings, such as a title, a badge or a category, instead of `{ title, badge }`; a param without a value (`undefined`, `null`) is left out like an empty one. (026d9df, 4eb8be6)
- `version` adds what the card draws besides its params to the image's version, such as the site name and the IDs of its images; the kit no longer adds the site name or requires one. (026d9df)
- `favicon()` no longer provides `icon`; a card draws the favicon with `media(settings.favicon)`, and its logo with `media()` of the logo field. `logo`, `mediaImage()` and `ImageSource` from 0.2.0 are gone with it. (026d9df)

## 0.2.0

### Minor Changes

- The card can draw the site's logo: `socialImage({ logo })` takes an image, and `mediaImage()` makes one of an image field, such as a logo in a site-wide entry. The card gets its `src` as `logo`, next to `icon`, and a new logo gives every image a new URL. (1a26e35)
- `IconSource` is now `ImageSource`, the type of both images. (1a26e35)

## 0.1.1

### Patch Changes

- A favicon that Takumi cannot decode (a damaged upload a browser still shows) no longer fails silently: the icon routes log why and answer 500, and a social image is drawn without the icon instead of failing. (9cb4c6a)
- A social image URL signed for an earlier design or favicon redirects to the current image instead of answering 404, so shares made before a change and pages rendered from a moment-old settings snapshot keep their image. (5df3e70)
- Logs go to the console method of their level, so Workers Logs files errors as errors and local previews print them. (5df3e70)
