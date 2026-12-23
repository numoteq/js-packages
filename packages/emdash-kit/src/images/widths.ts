/**
 * The widths an image exists in. Cloudflare bills every size of an image once a month, so there are
 * few, chosen by measurement: 480 for a thumbnail at 2x, 800 for a phone at 2x, 1200 for a phone at
 * 3x, 1600 for a desktop column at 2x and 2560 for a photo across the whole screen.
 */
export const WIDTHS = [480, 800, 1200, 1600, 2560];

/** The smallest of the widths that covers the wanted one, else the largest. */
export const servedWidth = (wanted: number): number =>
	WIDTHS.find((width) => width >= wanted) ?? Math.max(...WIDTHS);
