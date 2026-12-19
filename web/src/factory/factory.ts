// The bundled, read-only factory asset ([Library v1, Factory Patches](../../../docs/library.md#factory-patches)).
// Every entry goes through `validation` with the import rules (clamp, never repair): a factory Patch that needs
// correction is a bug in the asset, so it throws instead of loading.
import { definition } from '@llm-synth/schema';
import type { Definition, PatchJson } from '@llm-synth/schema';
import initEntry from '../../../content/factory/init.json' with { type: 'json' };
import { validatePatch } from '../validation/validate.ts';

export interface FactoryEntry {
  /** Stable id, `factory:<slug>`. */
  readonly id: string;
  readonly patch: PatchJson;
  /** The curated Prompt and Explanation shown in the Library; absent for `factory:init`. */
  readonly prompt?: string;
  readonly explanation?: string;
}

interface AssetEntry {
  id: string;
  patch: unknown;
  prompt?: string;
  explanation?: string;
}

/** The raw asset: one file per factory Patch in `content/factory/`. */
export const factoryAsset: readonly AssetEntry[] = [initEntry];

export function loadFactory(
  asset: readonly AssetEntry[] = factoryAsset,
  def: Definition = definition,
): FactoryEntry[] {
  return asset.map(({ id, patch, prompt, explanation }) => {
    const result = validatePatch(def, patch, 'import');
    if (!result.ok) {
      const why = result.errors.map((e) => `${e.path}: ${e.reason}`).join('; ');
      throw new Error(`factory Patch ${id} is invalid: ${why}`);
    }
    if (result.report.length > 0) throw new Error(`factory Patch ${id} needed ${result.report.length} correction(s)`);
    return { id, patch: result.patch, ...(prompt !== undefined ? { prompt } : {}), ...(explanation !== undefined ? { explanation } : {}) };
  });
}

/** Init, the Patch the app starts on. */
export function loadInit(): FactoryEntry {
  const init = loadFactory().find((e) => e.id === 'factory:init');
  if (!init) throw new Error('the factory asset has no factory:init');
  return init;
}
