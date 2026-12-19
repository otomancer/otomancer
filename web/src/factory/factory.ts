// The bundled, read-only factory asset ([Library v1, Factory Patches](../../../docs/library.md#factory-patches)).
// Every entry goes through `validation` with the import rules (clamp, never repair): a factory Patch that needs
// correction is a bug in the asset, so it throws instead of loading.
import { definition } from '@llm-synth/schema';
import type { Definition, PatchJson } from '@llm-synth/schema';
// factory-imports:start
import initEntry from '../../../content/factory/init.json' with { type: 'json' };
import glacierPad from '../../../content/factory/glacier-pad.json' with { type: 'json' };
import rubberBass from '../../../content/factory/rubber-bass.json' with { type: 'json' };
import kalimbaRipples from '../../../content/factory/kalimba-ripples.json' with { type: 'json' };
import radioStatic from '../../../content/factory/radio-static.json' with { type: 'json' };
// factory-imports:end
import fewShotList from '../../../content/few-shot.json' with { type: 'json' };
import { validatePatch } from '../validation/validate.ts';

export interface FactoryEntry {
  /** Stable id, `factory:<slug>`. */
  readonly id: string;
  readonly patch: PatchJson;
  /** The curated Prompt and Explanation shown in the Library; absent for `factory:init`. */
  readonly prompt?: string;
  readonly explanation?: string;
}

/** A file of `content/factory/`: the "Patch with provenance" shape, with the slug's id. `factory:init` has no provenance. */
interface AssetEntry {
  id: string;
  patch: unknown;
  provenance?: { prompt?: string; explanation?: string };
}

/** The raw asset: one file per factory Patch in `content/factory/`, Init first, then the slots in order. Written by `pnpm factory:sync`. */
// factory-asset:start
export const factoryAsset: readonly AssetEntry[] = [initEntry, glacierPad, rubberBass, kalimbaRipples, radioStatic];
// factory-asset:end

/** The slugs of the few-shot examples, in order (`content/few-shot.json`). It belongs to the Generation contract. */
export const fewShotSlugs: readonly string[] = fewShotList;

let bundled: FactoryEntry[] | undefined;

/** The bundled asset is validated once; an explicit asset (tests) is always validated afresh. */
export function loadFactory(
  asset: readonly AssetEntry[] = factoryAsset,
  def: Definition = definition,
): FactoryEntry[] {
  if (asset === factoryAsset && def === definition) return (bundled ??= validated(asset, def));
  return validated(asset, def);
}

function validated(asset: readonly AssetEntry[], def: Definition): FactoryEntry[] {
  return asset.map(({ id, patch, provenance }) => {
    const result = validatePatch(def, patch, 'import');
    if (!result.ok) {
      const why = result.errors.map((e) => `${e.path}: ${e.reason}`).join('; ');
      throw new Error(`factory Patch ${id} is invalid: ${why}`);
    }
    if (result.report.length > 0) throw new Error(`factory Patch ${id} needed ${result.report.length} correction(s)`);
    const { prompt, explanation } = provenance ?? {};
    return { id, patch: result.patch, ...(prompt !== undefined ? { prompt } : {}), ...(explanation !== undefined ? { explanation } : {}) };
  });
}

/** Init, the Patch the app starts on. */
export function loadInit(): FactoryEntry {
  const init = loadFactory().find((e) => e.id === 'factory:init');
  if (!init) throw new Error('the factory asset has no factory:init');
  return init;
}
