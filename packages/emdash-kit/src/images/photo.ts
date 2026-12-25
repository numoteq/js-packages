/** How a file starts: the bytes its format shows in, and what the upload calls it. */
export interface FileStart {
	readonly bytes: Uint8Array;
	readonly name: string;
	readonly type: string;
}

/** Enough for the first box of a HEIC, which lists its brands. */
export const START_BYTES = 256;

/** What the brands of a HEIF container say: HEVC pictures, or no more than that it is one. */
const HEIC_BRANDS = /^(hei[cxms]|hev[cxms]|mif1|msf1)$/;
const AVIF_BRANDS = /^avi[fs]$/;

const decoder = new TextDecoder("latin1");
/** One character per byte, so a position in the text is one in the bytes. */
export const latin1 = (bytes: Uint8Array) => decoder.decode(bytes);

function isHeic(bytes: Uint8Array): boolean {
	if (latin1(bytes.subarray(4, 8)) !== "ftyp") return false;
	const size = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
	const brands = latin1(bytes.subarray(8, size)).match(/[^]{4}/g) ?? [];
	// An AVIF names `mif1` too, and MP4 and MOV start with the same box.
	return (
		brands.some((brand) => HEIC_BRANDS.test(brand)) &&
		!brands.some((brand) => AVIF_BRANDS.test(brand))
	);
}

/** By name and type only, for a file that has not come yet. */
export const isCalledTiff = ({ name, type }: Omit<FileStart, "bytes">) =>
	/^image\/tiff\b/i.test(type) || /\.tiff?$/i.test(name);
export const isCalledHeic = ({ name, type }: Omit<FileStart, "bytes">) =>
	/^image\/hei[cf]\b/i.test(type) || /\.(hei[cf]|hif)$/i.test(name);

/**
 * Whether the file is a photo most browsers cannot show, HEIC or TIFF. Told by its bytes: Windows
 * sends HEIC without a type, and a name can be wrong. A TIFF has to be called one as well, because
 * camera raws (DNG, NEF, CR2) start the same and hold only a small preview where it has the picture.
 */
export function needsJpeg(start: FileStart): boolean {
	const magic = latin1(start.bytes.subarray(0, 4));
	const isTiff = magic === "II*\0" || magic === "MM\0*";
	return isHeic(start.bytes) || (isTiff && isCalledTiff(start));
}

export const jpegName = (name: string) =>
	`${name.replace(/\.(hei[cf]|hif|tiff?|jpe?g)$/i, "")}.jpg`;
