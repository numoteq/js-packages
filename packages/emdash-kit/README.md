# @numoteq/emdash-kit

Server pieces for [EmDash](https://emdashcms.com) sites on Astro and Cloudflare Workers. Each subpath is a module of its own with its own options; none imports another.

- `@numoteq/emdash-kit/social-image`: the image a share of a page shows, drawn by [Takumi](https://takumi.kane.tw) from the site's own card component, stylesheet and fonts, behind a signed URL.
- `@numoteq/emdash-kit/favicon`: every icon a site needs, drawn from the favicon in the admin (Settings > General).
- `@numoteq/emdash-kit/entry-retention`: deletes old entries of the collections you name, such as enquiries, for good, once a day.
- `@numoteq/emdash-kit/file-block`: the `file` and `audio` blocks of the rich text editor, a document to download and a recording to play, picked from the Media Library.
- `@numoteq/emdash-kit/images`: a limit on the sizes the site's images exist in, and so on what Cloudflare Images bills, and uploads of HEIC and TIFF photos, stored as JPEG.
- `@numoteq/emdash-kit/newsletter-consents`: the proof of every consent to a newsletter, in the site's own database.
- `@numoteq/emdash-kit/page-check`: two MCP tools for agents that edit the site: what its rich text can hold, and what a draft really shows on its page.
- `@numoteq/emdash-kit/video`: YouTube and Vimeo embeds that load nothing from those services before the visitor plays the video.
- `@numoteq/emdash-kit/visitor-choices`: a record of every cookie choice made in the site's c15t banner, with the text the visitor saw, in the site's own database.

The design stays with the site: the card is the site's own JSX with its own classes and the data it reads itself, and files, recordings and videos are rendered by the site's own components.

## Install

```sh
pnpm add -E @numoteq/emdash-kit
```

Peers: `astro`, `emdash`, `effect` (4.1), `takumi-js` and `react`. The site's Worker needs the `ASSETS` binding (the Cloudflare adapter adds it), `EMDASH_ENCRYPTION_KEY`, which EmDash requires anyway, and for the social image the version metadata binding `CF_VERSION_METADATA` (`bindings.versionMetadata()` in `cloudflare.config.ts`, `version_metadata` in a Wrangler file) in every mode, local ones included.

## Configure

Each module has its own file in the site and its own options.

```ts
// src/utils/favicon.ts
import { favicon as createFavicon } from "@numoteq/emdash-kit/favicon";

export const favicon = createFavicon();
```

The card is the site's own module: its params, the component and `card`, which reads what it shows besides the params and returns its JSX. Everything on it is the site's design:

```tsx
// src/components/ui/social-image/card.tsx
import type { CardContext } from "@numoteq/emdash-kit/social-image";

/** What differs from page to page. */
export interface CardParams {
	title: string;
	badge?: string;
}

export async function card({ params, fit, media }: CardContext<CardParams>) {
	const [settings, { info }] = await Promise.all([getSiteSettings(), getSiteInfo()]);
	const [titleSize, logo] = await Promise.all([
		fit({
			text: params.title,
			draw: (text, size) => <CardTitle text={text} size={size} />,
			box: TITLE_BOX,
			maxLines: TITLE_MAX_LINES,
		}),
		media(info.logo),
	]);
	return <Card {...params} titleSize={titleSize} siteName={settings.title ?? ""} logo={logo} />;
}
```

```ts
// src/utils/social-image.ts
import emojiFont from "@sableclient/twemoji-font/files/twemoji.woff2?url";
import { socialImage as createSocialImage } from "@numoteq/emdash-kit/social-image";
import type { CardParams } from "@/components/ui/social-image/card";
import css from "@/styles/global.css?inline";

export const socialImage = createSocialImage<CardParams>({
	css,
	fallbackFonts: [{ name: "Twemoji", url: emojiFont }],
});
```

The routes are one line each, visible in `src/pages/` (Astro takes endpoints only as `.ts` or `.js`):

```ts
// src/pages/social-image.png.ts
export const GET = socialImage.route(card);
// src/pages/icons/[file].ts
export const GET = favicon.icons;
// src/pages/favicon.ico.ts
export const GET = favicon.ico;
```

In the layout, the page's image and the icon links:

```astro
---
const imagePath = await socialImage.url({ title, badge })
const iconLinks = await favicon.links()
---
{iconLinks.map((link) => <link {...link} />)}
```

## Social image

The kit owns what must be the same everywhere: signing, versioning, fonts, measuring text, reading media, drawing and caching. It does not know what a card shows.

- **Params.** What differs from page to page goes into the URL: the card's `CardParams`, an interface of strings with optional keys for what not every page has. `createSocialImage<CardParams>` types `url()` and `route()` by it, so a page passing a key the card lacks, or a card for other params, fails the type check. An optional param may be `null` or `undefined` and is then left out. `v` and `s` are the URL's own keys.
- **Signature.** The URL carries an HMAC of the params and the version, with a key derived (HKDF) from the first key in `EMDASH_ENCRYPTION_KEY`. Only the site's own pages can make a URL, so nobody can draw their own text under the site's name or make the Worker render arbitrary images. A URL with any param changed, added, left out or repeated answers 404 before the card is built. Without the key `url()` returns `null` and the page goes without an image. Rotating the key (EmDash prepends the new one) changes every image URL.
- **Freshness.** `?v=` is the ID of the deployed Worker version, so a deploy, which is the only way the card's code, styles or fonts change, gives every image a new URL at once. What the card reads itself, such as the site name or a logo, shows in new shares within a day: the image is cached for a day at the edge and in browsers. A URL of another version, such as one of an earlier deploy, is drawn by the version that answers and cached for a minute only: while a deploy rolls out, the earlier version can still answer a new URL, and its drawing must not stay there. So the rule is simple: what differs from page to page is a param, the rest the card reads itself, and nothing has to be listed anywhere else. The networks that share a page keep its image for days of their own anyway.
- **Card.** `card` returns the card's JSX, or `null` for params the site has no card for (404). It runs only for a signed URL that the edge cache does not hold, never for a page.
- **Fonts.** Every family of the Astro Fonts API (`fonts` in `astro.config.mjs`) is registered under its CSS variable's name, and the stylesheet given to Takumi points each variable at it. The card's font utilities resolve exactly as on the site's pages, and a font changed in the config reaches the images without touching them. `fallbackFonts` cover characters the site's fonts lack (emoji, symbols); Takumi loads them only for a text that needs them.
- **`fit`.** Titles differ in length, so the size a title fits at is measured with the site's fonts: `fit` returns the largest size in `sizes` (default 48 to 96 px) at which `draw` fits `box` within `maxLines` (default 4). The line height is measured too, so `draw` should give it relative to the size. The longest word caps the size so it never breaks, unless it does not fit even at the smallest. The card should clamp the text to `maxLines` itself.
- **`media`.** An image field's value or a media setting such as `settings.favicon` becomes the `src` of an `<img>` in the card, read from EmDash's storage only when the card is drawn; `null` without a stored file. Takumi draws PNG, JPEG, WebP and SVG (EmDash itself takes no SVG upload); give the `<img>` only a height and it keeps the image's proportions. An image Takumi cannot decode is logged and left out of the card; storage that does not answer fails the image with 500, which is not cached.
- **Development.** In `astro dev` the assets binding does not serve the Fonts API files Vite generates, so the image route answers 500 there. The built Worker (preview, e2e, production) serves it.

## Favicon

The admin's favicon is the only source; there is no fallback icon in code. Upload a square PNG or JPEG of at least 512 × 512 px; a smaller or non-square one is logged as a warning when an icon is drawn.

| URL | Size |
| --- | --- |
| `/icons/icon-32.png` | 32 px, for the browser tab |
| `/icons/apple-touch-icon.png` | 180 px on an opaque background (`appleTouchBackground`, default white) |
| `/icons/icon-192.png`, `/icons/icon-512.png` | for the web app manifest (`favicon.manifestIcons()`) |
| `/favicon.ico` | 48 px, for tools that ask for it without reading the page |

iOS shows a transparent pixel of its icon black, so the kit fills them with `appleTouchBackground`. A favicon drawn as a rounded tile on transparency needs the tile's colour there, `createFavicon({ appleTouchBackground: "#2e6848" })`; with the default the corners iOS rounds again are white. The other icons keep their transparency.

The links and manifest icons carry `?v=` with the favicon's media ID and how the kit draws it, `appleTouchBackground` included, and are cached for a year. A URL without a version, such as `/favicon.ico`, is cached for a day, and one with another version for a minute, so a drawing by the earlier version during a deploy does not stay under the new URL. Uploading a new favicon changes the media ID, so it shows at once; "Replace" in the media library keeps the ID and shows within a day. Without a favicon in the admin the links are empty and the routes answer 404.

`EmDashHead` still links the uploaded original as `<link rel="icon">`; EmDash has no option to leave it out.

The manifest is the site's own route; it takes its icons from `favicon.manifestIcons()`.

## File and audio blocks

EmDash renders a `file` block but its editor has no command that inserts one, it has no block for a recording, and the Block Kit `media_picker` takes images only. This plugin adds `/file` with a select of the library's documents (every `application/*` file, newest first) and `/audio` with one of its recordings (`audio/*`).

```ts
// astro.config.mjs
import { fileBlock } from "@numoteq/emdash-kit/file-block";

emdash({
	plugins: [
		fileBlock({
			components: new URL("./src/components/blocks/prose-components.ts", import.meta.url),
			labels: { block: "Soubor ke stažení", audio: { block: "Nahrávka" } },
		}),
	],
});
```

`components` is the site's module that exports `blockComponents`, which EmDash merges into every `PortableText` of the site. The renderers get a `FileBlock` and an `AudioBlock`, which differ only in `_type`; one with no `file` has nothing to show yet:

```ts
// src/components/blocks/prose-components.ts
export const blockComponents = { file: ProseFile, audio: ProseAudio, iframe: ProseIframe };
```

```astro
---
import type { FileBlock } from "@numoteq/emdash-kit/file-block";

const { title, file } = Astro.props.node as FileBlock;
---
{file && <a href={file.url} download={file.filename}>{title || file.filename}</a>}
```

```astro
---
import type { AudioBlock } from "@numoteq/emdash-kit/file-block";

const { title, file } = Astro.props.node as AudioBlock;
---
{file && (
	<figure>
		<figcaption>{title || file.filename}</figcaption>
		<audio controls preload="none" src={file.url} />
	</figure>
)}
```

- **No query on the page.** Every save writes the picked file's name, address and size into the block, in rich text fields and in the rich text of page blocks. It cannot go stale: EmDash replaces only images, a new version of a document or a recording is a new file.
- **Uploads.** EmDash decides what may be uploaded; EmDash 1.8 takes every `audio/*` file and PDF, but not Word, Excel or ZIP.
- **Usage.** EmDash's media usage tracking does not see plugin blocks, so the library does not list the entry as a use of the file.

## Images

Cloudflare bills every size of every image once a month, format and quality aside, and EmDash's image endpoint makes whatever size a URL asks for. `images()` leaves five widths, 480, 800, 1200, 1600 and 2560 px, both on the site's pages and at the endpoint:

```js
// astro.config.mjs
import { images } from "@numoteq/emdash-kit/images";

integrations: [emdash({ /* … */ }), images()],
```

It goes after `emdash()` and needs the Cloudflare adapter's default `imageService`; the build fails otherwise. There is nothing to set, no key and no change to the `<Image>` components.

- Every `<Image>` prints only these widths, each rounded up to the next one. The `width` and `height` attributes stay as the page set them.
- The endpoint makes only these widths. Any other size, from an old link, the admin or a stranger, gets a permanent redirect to the width that covers it. An image therefore costs at most five transformations a month, whatever anyone requests. The images are those of the Media Library and the site's own files; a host the site adds to Astro's `image.domains` or `image.remotePatterns` brings all of its images.
- An original narrower than the width is never enlarged.

Two things to check on a site before turning it on:

- **Crops belong to CSS.** The endpoint always serves the whole image, so a `width` and `height` in another ratio than the original no longer crop it. Astro's layout styles (`object-fit: cover`) crop such an image; one without them needs `object-fit` of its own, or it looks stretched.
- **An image needs a width from the page.** With both `width: auto` and `height: auto` the browser derives the size from the file, and an original narrower than the printed width comes out smaller than intended. Set the width or the height in CSS, or a `max-width` on a wrapper.

### HEIC and TIFF photos

EmDash takes neither HEIC, in which iPhones save photos, nor TIFF, and most browsers show neither. `images()` turns them into JPEG on the way in, through the site's `IMAGES` binding, which the Cloudflare adapter adds:

- **What is stored** is the JPEG alone: `IMG_1.heic` becomes `IMG_1.jpg`, in full resolution, quality 90, turned the right way up. Of the photo's EXIF Cloudflare keeps only the copyright, so the place it was taken is gone.
- **Who can convert.** Only somebody EmDash has signed in and who may upload (contributor and up), so nobody else can make Cloudflare bill a transformation. Each photo costs one.
- **What counts as a photo.** The file's own bytes decide, since Windows sends HEIC without a type. A TIFF also has to be called one, because camera raws (DNG, NEF, CR2) start the same. Everything else, AVIF and videos included, goes to EmDash as it came.
- **Limits.** The binding takes 20 MB, 100 megapixels and 12,000 px a side, and only the first page of a TIFF. EmDash refuses a photo over them, or one Cloudflare cannot read, with "File type not allowed"; a conversion that failed is in the Worker's log. Only a field whose own `allowedMimeTypes` name `image/` or the format itself takes such a photo as it is.
- **Other ways in.** Uploads through EmDash's client and CLI are converted too. The MCP tool `media_upload` is not: it refuses HEIC and TIFF, as without this package. A HEIC named `.jpg` is converted only when it comes as a form; the admin sends such a file straight to the storage, unconverted.
- **Development.** The local stand-in for Cloudflare Images reads TIFF but not HEIC.

## Entry retention

Enquiries hold personal data, and nothing in EmDash deletes them. This plugin deletes the entries of the listed collections a number of calendar months after they were created, every night at 03:37 UTC:

```js
// astro.config.mjs
import { entryRetention } from "@numoteq/emdash-kit/entry-retention";

emdash({ plugins: [entryRetention({ months: { messages: 24, ebook_leads: 36 } })] });
```

- **The period the site promises.** Each collection has the one its privacy policy names, and the policy names the deletion. `{ collections: ["messages", "leads"], months: 24 }` is the short form for one period.

- **For good.** An entry goes whatever its status, from the trash too, with its revisions, comments, SEO data and everything else EmDash deletes with it. The plugin also clears what EmDash leaves behind: the entry's title in the index of media usage, and revisions of a deletion that failed halfway. Backups are out of its reach: D1's Time Travel keeps 30 days, and EmDash's own backups and exports live elsewhere.
- **Only what you list.** No other collection is touched. A listed collection that does not exist is logged as an error on every run and nothing is deleted for it. Options that make no sense, such as a period of `0`, fail the build.
- **Do not list proof of consent.** `newsletter_consents` ([Newsletter consents](#newsletter-consents)) has to outlive the enquiry it came with.
- **In batches.** One run deletes at most 150 entries of a collection and logs a warning when more are due; the next night goes on.
- **Logs** say how many entries of which collection were deleted, nothing about whose they were.
- **Hooks of other plugins** (`content:afterDelete`) and the page cache hear nothing of the deletion, so a collection with public pages does not belong here.

The site's Worker has to run EmDash's scheduled tasks (a Cron Trigger every minute), as for scheduled publishing.

## Newsletter consents

Who sends a newsletter has to be able to prove that each person agreed to it, and an enquiry with a ticked box is no proof: it is deleted one day, and it does not say what the box said. The form's action stores each consent as an entry of its own:

```ts
import { storeNewsletterConsent } from "@numoteq/emdash-kit/newsletter-consents";

if (input.newsletter) {
	await storeNewsletterConsent({
		submissionId: input.submissionId,
		email: input.email,
		form: "contact",
		shown: input.consent, // { wording, page }, sent by the form with the ticked box
	});
}
```

The site has the collection `newsletter_consents`, in its seed and in production, with a label in the language of its admin:

```json
{
	"slug": "newsletter_consents",
	"label": "Newsletter consents",
	"labelSingular": "Newsletter consent",
	"icon": "check-square",
	"supports": [],
	"routable": false,
	"titleField": "email",
	"dateField": "given_at",
	"fields": [
		{ "slug": "email", "label": "E-mail", "type": "string", "required": true },
		{ "slug": "wording", "label": "Exact wording", "type": "text", "required": true },
		{ "slug": "given_at", "label": "When", "type": "datetime", "required": true },
		{ "slug": "form", "label": "Form", "type": "string", "required": true },
		{ "slug": "page", "label": "Page", "type": "string", "required": true }
	]
}
```

- **The wording comes from the page.** The form sends the words it rendered next to the box, so the record holds what the visitor read even when an editor has changed them since. The box starts empty.
- **Before anything that ends a repeated request.** The submission ID makes a repeated call harmless, so a retry of the form gives a record that failed another try.
- **Never in the way.** The call does not throw. A consent that could not be stored, or came without its wording, leaves one log line, `newsletter_consent_not_stored`, with the submission's ID and no personal data, and the call returns `false`.
- **Nothing more is stored:** no IP address, no browser and no link to the enquiry.
- **Retention is the site's.** The proof is needed as long as the newsletter goes out and for the limitation period after, and only the site knows when somebody unsubscribed.

## Page check

Two read-only MCP tools for agents that edit the site through EmDash's MCP server (EmDash 1.7 or later):

- `page-check__rich_text` lists what the rich text of a collection can hold, each element with the JSON to write and the fields it was seen in. It names an element only when the installed EmDash's editor or one of the site's plugins offers it, and tries it on the site's own page, in memory, before saying that it shows. Elements of a plugin whose values it would have to make up are not tried, only listed as `not_verified`.
- `page-check__draft` renders the draft of an entry as a visitor would see it once published, and lists the text, images, videos, files, embeds and links on the page. Above all it lists the stored blocks and elements that put nothing on the page, and files the Media Library does not have. A block that shows nothing because one of its yes/no fields switches it off, or because it holds no content, is listed apart in `off_or_empty`.

Both name in `fields_not_on_page` the fields a page shows nothing from: a copy of the text kept for the search, a text for another state of the entry, a field no page reads. What such a field holds is no fault of a draft, and what an agent writes there nobody sees. The check decides by a plain paragraph put into the field in memory, not by what is stored, so a field that holds nothing but a broken video stays a fault.

```js
// astro.config.mjs
import { pageCheck, pageCheckRenderer } from "@numoteq/emdash-kit/page-check";

integrations: [
	emdash({ plugins: [pageCheck()] }),
	pageCheckRenderer(), // after emdash()
],
```

An administrator then allows the plugin's MCP tools in the admin, and again after an update that changes a tool's name, description or inputs. Until then the tools are missing from MCP.

Both tools need the right to read drafts (`content:read_drafts`, contributor and up) and a token with `content:read` and `mcp:tools:page-check`. EmDash grants the general `mcp:tools` to administrators only, so the site also lists the plugin's own scope in its OAuth metadata, from which MCP clients take what to ask for. A client connected before that has to connect again.

The page is rendered inside the running request, usually four or five times per call and at most about thirty times, over the request's own database connection. No preview link is made, nothing is written and no cache keeps the result. The tools read HTML: they do not see colours, sizes or positions, nor that another site refuses to be embedded in an `iframe`, and report what an island draws only in the browser as `not_sure`. An entry without a page of its own can be checked on another one through `page`.

## Video

`videoPlayer(address)` recognises the address EmDash's `iframe` block (`/youtube`, `/iframe`) stores and returns the `provider`, the player's `src`, set to play at once and to track as little as the service allows, and for YouTube a `thumbnail`. Any other address returns `null`; render it as EmDash does. The site shows the thumbnail with its own play button and puts the iframe on the page after a click.

The thumbnail comes from the site itself, through one route:

```ts
// src/pages/video-thumbnail/[id].jpg.ts
export { youtubeThumbnail as GET } from "@numoteq/emdash-kit/video";
```

## Visitor choices

Who asks for consent has to be able to prove it. c15t keeps the choice in the browser only; this module stores each one as a row in the site's own D1, with the exact text the banner and the dialog showed. c15t runs in its `local()` mode, as before.

```js
// astro.config.mjs
import { visitorChoices } from "@numoteq/emdash-kit/visitor-choices";

emdash({ plugins: [visitorChoices()] });
```

```ts
// the module c15t's `clientEntrypoint` names
import { recordChoices } from "@numoteq/emdash-kit/visitor-choices/client";
import { getConsentClient } from "c15t/astro/client";

export default { callbacks: recordChoices(getConsentClient) } satisfies C15tClientOptionsExtension;
```

```astro
---
// the layout with the banner
import { visitorChoiceText } from "@numoteq/emdash-kit/visitor-choices/text"

const choiceText = await visitorChoiceText({
  language: "cs",
  title: info.cookie_banner_title,
  text: info.cookie_banner_text, // a string or rich text
  dialog: info.cookie_dialog_text,
  messages: cookieConsent.i18n.messages.cs, // c15t's wording
  categories: cookieConsent.consentCategories,
  accept: "Souhlasím", // only when the banner's button says something else than `common.acceptAll`
})
---
<Fragment set:html={choiceText} />
```

The dialog should show the visitor the ID of their choice, `getConsentClient()?.getConsent().subject?.subjectId`: it is the only way to find their records. The site can also set `acknowledgeNoRecords: true` in `local()`, which silences c15t's warning that nobody keeps records.

- **What is stored.** The random ID c15t gave the browser, the time by the visitor's clock and by the server's, the action (`accept`, `reject`, `custom`), what was allowed, whether in the banner or in the dialog, the host and the ID of the text. No IP address and no browser. Each version of the text is stored once.
- **Proof of the text.** The page carries its text signed with a key derived from `EMDASH_ENCRYPTION_KEY`, and the browser sends it back with the choice. So the record holds what that very page said, even when it came from a cache and an editor has changed the text since. A text the site did not sign is not stored; the choice is. A rotated key keeps working as long as the old one stays in the list.
- **Never in the way.** c15t applies the choice first and nothing waits for the record. A choice the server did not get stays in `localStorage` and goes again on the next pages, for 30 days. Without the key, choices are recorded without their text and the Worker logs an error. Only a visitor with storage blocked, whose single request fails, stays without a record.
- **Earlier choices.** A choice made before the site kept records is handed over on the visitor's next page, with its original time and the action `earlier`. Nobody is asked again.
- **In the admin.** Administrators, and nobody below, find the records by the visitor's ID under _Cookie choices_, see which choice withdrew what, and can delete them all. `visitorChoices({ labels })` translates the page.
- **Retention.** Every night at 03:17 UTC, records older than 4 years are deleted: c15t keeps a choice for a year, and the limitation period (§ 30 of the Czech Act 250/2016) is three. One run deletes at most 10,000.
- **Insert only.** A repeated request changes nothing, and nobody can rewrite a record. The browser reports the choice, though, so somebody can send an invented one under an ID of their own; EmDash refuses requests from other sites' pages.
- **Names.** `visitor-choices` is on none of the ad blockers' lists (EasyList, EasyPrivacy, EasyList Cookie, uBlock, AdGuard, Brave; December 2026). Names with `consent` or `cookie` are.

The site's list of cookies has to name the `localStorage` entries `visitor-choices` and `visitor-choices:…` as necessary.
