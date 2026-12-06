---
"@numoteq/emdash-kit": minor
---

- The site builds its card in its own route: `socialImage.route(build)` gives the builder the signed `params`, `fit` to size a text with the site's fonts and `media` to draw an image field or a media setting, and draws the JSX it returns. The `card`, `title` and `icon` options and `GET` are gone, and the kit no longer knows what a card shows.
- A page signs any params its card draws: `url(params)` takes any strings, such as a title, a badge or a category, instead of `{ title, badge }`; a param without a value (`undefined`, `null`) is left out like an empty one.
- `version` adds what the card draws besides its params to the image's version, such as the site name and the IDs of its images; the kit no longer adds the site name or requires one.
- `favicon()` no longer provides `icon`; a card draws the favicon with `media(settings.favicon)`, and its logo with `media()` of the logo field. `logo`, `mediaImage()` and `ImageSource` from 0.2.0 are gone with it.
