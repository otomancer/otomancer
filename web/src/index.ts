import { normalizedToReal } from '@llm-synth/schema';
import { uiParams } from '@llm-synth/schema/generated/ui-metadata.ts';

// Placeholder for the web app (Vite + Svelte arrive with a later ticket): proves the schema wiring.
export function cutoffAtHalf(): number {
  const cutoff = uiParams.find((p) => p.id === 'filter.cutoff');
  if (!cutoff) throw new Error('filter.cutoff missing from the generated UI metadata');
  return normalizedToReal(cutoff, 0.5);
}
