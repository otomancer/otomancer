import { readFileSync } from 'node:fs';

/** A complete LLM-facing answer (`arrays` shape), as the model would stream it. */
export const GLASS_RAIN = readFileSync(new URL('../fixtures/glass-rain.arrays.json', import.meta.url), 'utf8');
