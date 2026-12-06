# @numoteq/emdash-kit

Server pieces for [EmDash](https://emdashcms.com) sites on Astro and Cloudflare Workers. Each subpath is a module of its own; neither imports the other, and the site joins them in its configuration.

- `@numoteq/emdash-kit/social-image`: the image a share of a page shows, drawn by [Takumi](https://takumi.kane.tw) from the site's own card component, stylesheet and fonts, behind a signed URL.
- `@numoteq/emdash-kit/favicon`: every icon a site needs, drawn from the favicon in the admin (Settings > General).

The design stays with the site: the card is the site's own JSX with its own classes. The kit owns what must be the same everywhere: reading fonts and files on Workers, signing, versioning, caching and drawing.

## Install

```sh
pnpm add -E @numoteq/emdash-kit
```

Peers: `astro`, `emdash`, `effect` (4.1), `takumi-js` and `react`. The site's Worker needs the `ASSETS` binding (the Cloudflare adapter adds it) and `EMDASH_ENCRYPTION_KEY`, which EmDash requires anyway.

## Configure

One file in the site holds both modules:

```ts
// src/utils/images.ts
import emojiFont from "@sableclient/twemoji-font/files/twemoji.woff2?url";
import { favicon as createFavicon } from "@numoteq/emdash-kit/favicon";
import { mediaImage, socialImage as createSocialImage } from "@numoteq/emdash-kit/social-image";
import cardSource from "@/components/ui/social-image/card.tsx?raw";
import { Card, CardTitle, TITLE_BOX, TITLE_LINE_HEIGHT } from "@/components/ui/social-image/card";
import css from "@/styles/global.css?inline";
import { getSiteInfo } from "@/utils/site-info";

export const favicon = createFavicon();

export const socialImage = createSocialImage({
	card: Card,
	title: { component: CardTitle, box: TITLE_BOX, lineHeight: TITLE_LINE_HEIGHT },
	css,
	source: cardSource,
	fallbackFonts: [{ name: "Twemoji", url: emojiFont }],
	icon: favicon.icon,
	logo: mediaImage(async () => (await getSiteInfo()).info.logo),
});
```

Routes are one line each, visible in `src/pages/`:

```ts
// src/pages/social-image.png.ts
export const GET = socialImage.GET;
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

- **Text.** The page decides what its image says (`title`, an optional `badge`) and the layout asks for its URL. Nothing is looked up again when the image is drawn.
- **Signature.** The URL carries an HMAC of the text and the version, with a key derived (HKDF) from the first key in `EMDASH_ENCRYPTION_KEY`. Only the site's own pages can make a URL, so nobody can draw their own text under the site's name or make the Worker render arbitrary images. Without the key `url()` returns `null` and the page goes without an image. Rotating the key (EmDash prepends the new one) changes every image URL.
- **Images.** The card gets `icon` and `logo` as the `src` of an image, or `null` when the site has none, and decides whether and where to draw them. `icon` is a square mark, usually `favicon.icon`; `logo` is any image the site keeps in an image field, through `mediaImage()`, whose loader should be a read EmDash caches for the request, since it runs for every page. Takumi draws PNG, JPEG, WebP and SVG; give the `<img>` only a height and it keeps the image's proportions. An image Takumi cannot decode is logged and the card is drawn without its images.
- **Version.** `?v=` hashes the card's source, the stylesheet, the font files, the site name and the versions of the icon and the logo (their media IDs). Editing the card or the brand gives every image a new URL by itself, so an image is cached for a year at the edge and in browsers.
- **Fonts.** Every family of the Astro Fonts API (`fonts` in `astro.config.mjs`) is registered under its CSS variable's name, and the stylesheet given to Takumi points each variable at it. The card's font utilities resolve exactly as on the site's pages, and a font changed in the config reaches the images without touching them. `fallbackFonts` cover characters the site's fonts lack (emoji, symbols); Takumi loads them only for a text that needs them.
- **Title.** The kit measures the site's title component in `title.box` and draws it at the largest size in `title.sizes` (default 48 to 96 px) that fits within `title.maxLines` (default 4); the longest word caps the size so it never breaks, unless it does not fit even at the smallest. The card renders the same component at that size.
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
