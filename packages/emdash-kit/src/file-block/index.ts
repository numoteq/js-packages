import type { PluginDescriptor } from "emdash";

import pkg from "../../package.json" with { type: "json" };

/** What a block of rich text with a file of the Media Library stores. */
interface MediaBlock<Type extends string> {
	_type: Type;
	_key: string;
	/** The option picked in the editor: the file's name and media ID. */
	media?: string;
	/** What the page calls the file, when that is not its filename. */
	title?: string;
	/** The picked file, written on every save. Missing until a file is picked. */
	file?: { filename: string; url: string; size: number | null };
}

/** A document to download. */
export type FileBlock = MediaBlock<"file">;
/** A recording to play. */
export type AudioBlock = MediaBlock<"audio">;

interface BlockLabels {
	/** The block's name in the slash menu. */
	readonly block?: string;
	/** Under the name in the slash menu. */
	readonly description?: string;
	/** The field with the library's files. */
	readonly file?: string;
	/** The field with the title. */
	readonly title?: string;
}

/** The texts an editor sees, of the `file` block and under `audio` of the other. In English unless set. */
export interface FileBlockLabels extends BlockLabels {
	readonly audio?: BlockLabels;
}

export interface FileBlockOptions {
	/**
	 * The site's module that exports `blockComponents`, the renderers EmDash merges into every
	 * `PortableText`: `file` and `audio` for these blocks, and any other type the site renders itself.
	 */
	readonly components: string | URL;
	readonly labels?: FileBlockLabels;
}

export const PLUGIN = { id: "file-block", version: pkg.version };

/**
 * The `file` and `audio` blocks of the rich text editor, for the `plugins` of the `emdash()`
 * integration.
 */
export function fileBlock({
	components,
	labels = {},
}: FileBlockOptions): PluginDescriptor<FileBlockLabels> {
	return {
		...PLUGIN,
		format: "native",
		entrypoint: "@numoteq/emdash-kit/file-block/plugin",
		componentsEntry: String(components),
		options: labels,
	};
}
