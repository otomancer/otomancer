// Preparation of a Reference image ([Reference image, Preparation](../../../docs/reference-image.md#preparation)).
// The original file never leaves the device: the page makes one normalized copy, the same for every provider. The
// browser decodes the file and applies the EXIF orientation; the long side is scaled down to 768 px (never cropped,
// distorted or enlarged); transparency is flattened onto white; the result is encoded as JPEG, quality 0.85, sRGB.
// Encoding from pixels drops every piece of metadata, GPS position included.

export const MAX_LONG_SIDE = 768;
export const JPEG_QUALITY = 0.85;
/** The thumbnail kept in the Generation record. */
export const THUMBNAIL_LONG_SIDE = 256;

/** Why a file cannot be used, before any request. The page words each in the UI language. */
export type ImageProblem = 'svg' | 'undecodable';

export class ImageError extends Error {
  readonly problem: ImageProblem;
  constructor(problem: ImageProblem) {
    super(problem === 'svg' ? 'SVG images are not accepted' : 'The browser cannot decode this file as an image');
    this.name = 'ImageError';
    this.problem = problem;
  }
}

/** The prepared copy. `canvas` is what the preview draws from; `data` is the raw base64 of the JPEG, without a `data:` prefix. */
export interface PreparedImage {
  readonly mediaType: 'image/jpeg';
  readonly data: string;
  readonly width: number;
  readonly height: number;
  readonly canvas: HTMLCanvasElement;
  /** Base64 JPEG, long side at most 256 px: the one copy a Generation record keeps. */
  readonly thumbnail: string;
}

/** The size with the long side at most `max`, same ratio, never enlarged. */
export function fitWithin(width: number, height: number, max = MAX_LONG_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** SVG by MIME type, by extension, or by content: a file's `type` may be empty. `head` is the start of the file. */
export function isSvg(file: { readonly type: string; readonly name: string }, head: Uint8Array): boolean {
  if (file.type === 'image/svg+xml' || /\.svgz?$/i.test(file.name)) return true;
  const text = new TextDecoder().decode(head.subarray(0, 1024));
  return /^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype\s+svg[^>]*>\s*)?<svg[\s>]/i.test(text);
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** A JPEG of the prepared copy with the long side at most 256 px, as base64. The prepared copy is already flat and metadata-free. */
async function thumbnailOf(source: HTMLCanvasElement): Promise<string> {
  const { width, height } = fitWithin(source.width, source.height, THUMBNAIL_LONG_SIDE);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { colorSpace: 'srgb' });
  if (context === null) throw new ImageError('undecodable');
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
  if (blob === null || blob.type !== 'image/jpeg') throw new ImageError('undecodable');
  return toBase64(new Uint8Array(await blob.arrayBuffer()));
}

/** Decodes, orients, scales, flattens and encodes `file`. Throws an `ImageError` before anything is sent. */
export async function prepareImage(file: File): Promise<PreparedImage> {
  if (isSvg(file, new Uint8Array(await file.slice(0, 1024).arrayBuffer()))) throw new ImageError('svg');
  let bitmap: ImageBitmap;
  try {
    // 'from-image' applies the EXIF orientation. An animated image gives its first frame.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new ImageError('undecodable');
  }
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { colorSpace: 'srgb' });
    if (context === null) throw new ImageError('undecodable');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
    if (blob === null || blob.type !== 'image/jpeg') throw new ImageError('undecodable');
    return { mediaType: 'image/jpeg', data: toBase64(new Uint8Array(await blob.arrayBuffer())), width, height, canvas, thumbnail: await thumbnailOf(canvas) };
  } finally {
    bitmap.close();
  }
}
