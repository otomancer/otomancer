import { normalizedToReal } from '@llm-synth/schema';
import { uiParams } from '@llm-synth/schema/generated/ui-metadata.ts';

// Proves the schema wiring from the web package (the app itself starts at main.ts).
export function cutoffAtHalf(): number {
  const cutoff = uiParams.find((p) => p.id === 'filter.cutoff');
  if (!cutoff) throw new Error('filter.cutoff missing from the generated UI metadata');
  return normalizedToReal(cutoff, 0.5);
}
