# @numoteq/emdash-kit

Server pieces for [EmDash](https://emdashcms.com) sites on Astro and Cloudflare Workers. Each subpath is a module of its own with its own options; neither imports the other.

- `@numoteq/emdash-kit/social-image`: the image a share of a page shows, drawn by [Takumi](https://takumi.kane.tw) from the site's own card component, stylesheet and fonts, behind a signed URL.
- `@numoteq/emdash-kit/favicon`: every icon a site needs, drawn from the favicon in the admin (Settings > General).

The design stays with the site: the card is the site's own JSX with its own classes and data, built in the site's own route.

## Install

```sh
pnpm add -E @numoteq/emdash-kit
```

Peers: `astro`, `emdash`, `effect` (4.1), `takumi-js` and `react`. The site's Worker needs the `ASSETS` binding (the Cloudflare adapter adds it) and `EMDASH_ENCRYPTION_KEY`, which EmDash requires anyway.

## Configure

Each module has its own file in the site and its own options.

```ts
// src/utils/favicon.ts
import { favicon as createFavicon } from "@numoteq/emdash-kit/favicon";

export const favicon = createFavicon();
```

```ts
// src/utils/social-image.ts
import emojiFont from "@sableclient/twemoji-font/files/twemoji.woff2?url";
import { socialImage as createSocialImage } from "@numoteq/emdash-kit/social-image";
import { getSiteSettings } from "emdash";
import cardSource from "@/components/ui/social-image/card.tsx?raw";
import css from "@/styles/global.css?inline";
import { getSiteInfo } from "@/utils/site-info";

export const socialImage = createSocialImage({
	css,
	source: cardSource,
	fallbackFonts: [{ name: "Twemoji", url: emojiFont }],
	// What the card draws besides its params: a change gives every image a new URL.
	version: async () => {
		const [settings, { info }] = await Promise.all([getSiteSettings(), getSiteInfo()]);
		// A cached entry may carry its date as a string; either way it reads the same.
		const updated = info.updatedAt ? new Date(info.updatedAt).toISOString() : "";
		return [settings.title, settings.favicon?.mediaId, updated].join("\0");
	},
});
```

The card is the site's own module, the one `source` hashes. Next to the component it exports the builder, which reads what the card shows and returns its JSX; everything on it is the site's design:

```tsx
// src/components/ui/social-image/card.tsx
export const card: CardBuilder = async ({ params, fit, media }) => {
	const [settings, { info }] = await Promise.all([getSiteSettings(), getSiteInfo()]);
	const titleSize = await fit({
		text: params.title ?? "",
		draw: (text, size) => <CardTitle text={text} size={size} />,
		box: TITLE_BOX,
		lineHeight: TITLE_LINE_HEIGHT,
		maxLines: TITLE_MAX_LINES,
	});
	return (
		<Card
			title={params.title ?? ""}
			badge={params.badge}
			titleSize={titleSize}
			siteName={settings.title ?? ""}
			logo={await media(info.logo)}
		/>
	);
};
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

- **Params.** A page gives `url()` any strings its card draws (a title, a badge, a category). They are trimmed, and the empty ones and those without a value (`undefined`, `null`) are left out; with none left there is no URL. The route gets them back as `params`. `v` and `s` are the URL's own keys.
- **Signature.** The URL carries an HMAC of the params and the version, with a key derived (HKDF) from the first key in `EMDASH_ENCRYPTION_KEY`. Only the site's own pages can make a URL, so nobody can draw their own text under the site's name or make the Worker render arbitrary images. A URL with any param changed, added or repeated answers 404 before the card is built. Without the key `url()` returns `null` and the page goes without an image. Rotating the key (EmDash prepends the new one) changes every image URL.
- **Version.** `?v=` hashes the card's source, the stylesheet, the font files and what the site's `version` returns. Editing the card, or what `version` covers, gives every image a new URL by itself, so an image is cached for a year at the edge and in browsers. A URL of an earlier version redirects to the current one, so older shares keep their image.
- **Card.** The route's builder returns the card's JSX, or `null` for params the site has no card for (404). It runs only for a signed URL of the current version that the edge cache does not hold.
- **Fonts.** Every family of the Astro Fonts API (`fonts` in `astro.config.mjs`) is registered under its CSS variable's name, and the stylesheet given to Takumi points each variable at it. The card's font utilities resolve exactly as on the site's pages, and a font changed in the config reaches the images without touching them. `fallbackFonts` cover characters the site's fonts lack (emoji, symbols); Takumi loads them only for a text that needs them.
- **`fit`.** Titles differ in length, so the size a title fits at is measured with the site's fonts: `fit` returns the largest size in `sizes` (default 48 to 96 px) at which `draw` fits `box` within `maxLines` (default 4). The longest word caps the size so it never breaks, unless it does not fit even at the smallest. The card should clamp the text to `maxLines` itself.
- **`media`.** An image field's value or a media setting such as `settings.favicon` becomes the `src` of an `<img>` in the card, read from EmDash's storage only when the card is drawn; `null` without a stored file. Takumi draws PNG, JPEG, WebP and SVG; give the `<img>` only a height and it keeps the image's proportions. An image Takumi cannot decode is logged and the card is built again without media; storage that does not answer fails the image with 500, which is not cached.
- **Development.** In `astro dev` the assets binding does not serve the Fonts API files Vite generates, so the image route answers 500 there. The built Worker (preview, e2e, production) serves it.

## Favicon

The admin's favicon is the only source; there is no fallback icon in code. Upload a square PNG or JPEG of at least 512 × 512 px; a smaller or non-square one is logged as a warning when an icon is drawn.

| URL | Size |
| --- | --- |
| `/icons/icon-32.png` | 32 px, for the browser tab |
| `/icons/apple-touch-icon.png` | 180 px on an opaque background (`appleTouchBackground`, default white) |
| `/icons/icon-192.png`, `/icons/icon-512.png` | for the web app manifest (`favicon.manifestIcons()`) |
| `/favicon.ico` | 48 px, for tools that ask for it without reading the page |

The links and manifest icons carry `?v=` with the favicon's media ID and are cached for a year. `/favicon.ico` and a URL without the current version are cached for a day. Uploading a new favicon changes the media ID, so it shows at once; "Replace" in the media library keeps the ID and shows within a day. Without a favicon in the admin the links are empty and the routes answer 404.

`EmDashHead` still links the uploaded original as `<link rel="icon">`; EmDash has no option to leave it out.

The manifest is the site's own route; it takes its icons from `favicon.manifestIcons()`.
