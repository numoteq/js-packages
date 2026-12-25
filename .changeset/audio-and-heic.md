---
"@numoteq/emdash-kit": minor
---

`fileBlock()` also adds the `audio` block, `/audio` in the editor: a recording picked from the Media Library, for the site's own player. The site renders it under `audio` in `blockComponents`; `AudioBlock` is its type, and `labels.audio` its texts. The page check offers it to agents.

`images()` stores uploaded HEIC and TIFF photos as JPEG, in full resolution, turned the right way up and without the place they were taken. Nothing changes in the site's config.
