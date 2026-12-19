// The harness's JSON files: indented, ending in a newline, so that the committed ones diff well.
import { readFileSync, writeFileSync } from 'node:fs';

export const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
export const writeJson = (path: string, value: unknown): void => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
