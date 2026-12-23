// The images of the blind matching test (docs/reference-image.md, Release bar), kept in `eval/images/` with their licences.
import { fileURLToPath } from 'node:url';
import { readJson } from './files.ts';

const DIR = fileURLToPath(new URL('../images/', import.meta.url));

export interface MatchingImage {
  /** A short slug, also the name of the Generation record. It never reaches the listening page. */
  readonly id: string;
  readonly file: string;
  /** For the maintainer only. */
  readonly subject: string;
  readonly title: string;
  readonly source: string;
  readonly author: string;
  readonly license: string;
  readonly licenseUrl: string;
  /** Absolute path of the file. */
  readonly path: string;
}

export function loadMatchingImages(): readonly MatchingImage[] {
  const { images } = readJson<{ images: Omit<MatchingImage, 'path'>[] }>(`${DIR}images.json`);
  return images.map((image) => ({ ...image, path: `${DIR}${image.file}` }));
}
