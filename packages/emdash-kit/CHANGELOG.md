# @numoteq/emdash-kit

## 0.2.0

### Minor Changes

- The card can draw the site's logo: `socialImage({ logo })` takes an image, and `mediaImage()` makes one of an image field, such as a logo in a site-wide entry. The card gets its `src` as `logo`, next to `icon`, and a new logo gives every image a new URL. (1a26e35)
- `IconSource` is now `ImageSource`, the type of both images. (1a26e35)

## 0.1.1

### Patch Changes

- A favicon that Takumi cannot decode (a damaged upload a browser still shows) no longer fails silently: the icon routes log why and answer 500, and a social image is drawn without the icon instead of failing. (9cb4c6a)
- A social image URL signed for an earlier design or favicon redirects to the current image instead of answering 404, so shares made before a change and pages rendered from a moment-old settings snapshot keep their image. (5df3e70)
- Logs go to the console method of their level, so Workers Logs files errors as errors and local previews print them. (5df3e70)
