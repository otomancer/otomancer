// Generation, app side ([Generation contract v1](../../../docs/generation-contract.md)): composes the request, runs the
// Variation, and applies the result. A completed Variation becomes a `variation` Library entry (Provenance included)
// and the current Patch in one undo step, with Macro positions 0 (the mapping writes them); the Generation record
// is archived beside it. A failed or cancelled call changes nothing. The thread is in memory: it is the turns of this
// session, not a store.
//
// One Variation, the faithful direction, `new` only. Fan-out, retries, timeouts, the runaway abort and the schema
// fallback are ticket 21; Refinement and Generation during Morph are ticket 22.
import { definition } from '@llm-synth/schema';
import type { Adapter } from '../llm/adapter.ts';
import { CONTRACT_VERSION, DIRECTIONS, composeRequest } from '../llm/compose.ts';
import type { Progress } from '../llm/parser.ts';
import type { GenerationRecord, VariationRecord } from '../llm/record.ts';
import { runVariation } from '../llm/variation.ts';
import type { FailureClass, VariationResult } from '../llm/variation.ts';
import type { Correction } from '../validation/validate.ts';
import type { RailItem } from '../library/entry.ts';
import type { Library } from '../library/library.ts';
import type { PatchStore } from './patchStore.ts';

/** What a Variation card shows ([UI v1, Generate mode](../../../docs/ui.md#generate-mode)). */
export interface Card {
  readonly name: string;
  readonly macroNames: readonly string[];
  readonly oscATable: string;
  readonly patternMode: string;
  readonly tempo: number;
}

export interface VariationView {
  readonly direction: string;
  readonly progress: Progress;
  readonly card: Card | null;
  readonly explanation: string;
  readonly report: readonly Correction[];
  readonly failure: FailureClass | null;
  readonly message: string | null;
  /** The Library entry made for it, when it succeeded. */
  readonly entryId: string | null;
  /** The Patch was made the current Patch (it is not while Morph is engaged). */
  readonly loaded: boolean;
}

export interface Turn {
  readonly id: string;
  readonly kind: 'new';
  readonly text: string;
  readonly status: 'running' | 'done' | 'failed' | 'cancelled';
  readonly provider: string;
  readonly model: string;
  readonly variation: VariationView;
}

export interface GeneratorState {
  readonly turns: readonly Turn[];
  readonly running: boolean;
}

/** The provider the next Generation goes to: an adapter built with its key, and the model. */
export interface Resolved {
  readonly adapter: Adapter;
  readonly provider: string;
  readonly model: string;
}

export interface GeneratorDeps {
  readonly library: Pick<Library, 'addEntry' | 'addGeneration'>;
  readonly store: Pick<PatchStore, 'loadPatch' | 'state'>;
  /** `null` when Generation is off (no key): nothing is called. */
  readonly resolve: () => Resolved | null;
  /** A Variation was loaded as the current Patch. */
  readonly onLoaded?: (entry: RailItem) => void;
  readonly now?: () => number;
  readonly uuid?: () => string;
}

export interface Generator {
  readonly state: GeneratorState;
  subscribe(listener: (state: GeneratorState) => void): () => void;
  generate(prompt: string): Promise<void>;
  /** Aborts the call in flight. */
  cancel(): void;
}

export function createGenerator(deps: GeneratorDeps): Generator {
  const now = deps.now ?? (() => Date.now());
  const uuid = deps.uuid ?? (() => globalThis.crypto.randomUUID());
  const listeners = new Set<(s: GeneratorState) => void>();
  let turns: readonly Turn[] = [];
  let running = false;
  let controller: AbortController | null = null;
  let state: GeneratorState = { turns, running };

  const publish = () => {
    state = { turns, running };
    for (const l of listeners) l(state);
  };
  const patchTurn = (id: string, change: (t: Turn) => Turn) => {
    turns = turns.map((t) => (t.id === id ? change(t) : t));
    publish();
  };

  async function generate(prompt: string): Promise<void> {
    const text = prompt.trim();
    if (running || text === '') return;
    const resolved = deps.resolve();
    if (resolved === null) return;
    const { adapter, provider, model } = resolved;

    const id = uuid();
    const direction = DIRECTIONS[0]!;
    const request = composeRequest({ shape: adapter.shape, model, prompt: text, direction });
    controller = new AbortController();
    running = true;
    const empty: VariationView = { direction: direction.id, progress: { stage: 'engine', engineValues: 0 }, card: null, explanation: '', report: [], failure: null, message: null, entryId: null, loaded: false };
    turns = [...turns, { id, kind: 'new', text, status: 'running', provider, model, variation: empty }];
    publish();

    let result: VariationResult;
    try {
      result = await runVariation({
        adapter,
        request,
        signal: controller.signal,
        onProgress: (progress) => patchTurn(id, (t) => ({ ...t, variation: { ...t.variation, progress } })),
      });
    } catch (e) {
      // Cancel: the turn stays in the thread as cancelled, and nothing is recorded or changed.
      if ((e as Error).name !== 'AbortError') throw e;
      running = false;
      controller = null;
      patchTurn(id, (t) => ({ ...t, status: 'cancelled' }));
      return;
    }

    try {
      await finish(id, { text, provider, model, direction: direction.id, effort: request.effort }, result);
    } finally {
      running = false;
      controller = null;
      publish();
    }
  }

  /** Applies a finished Variation: the entry and the current Patch on success, then the archive record. */
  async function finish(id: string, ask: { text: string; provider: string; model: string; direction: string; effort: string }, result: VariationResult): Promise<void> {
    const { text, provider, model, direction, effort } = ask;
    let variation: VariationRecord;
    if (result.ok) {
      const entry = await deps.library.addEntry({
        origin: 'variation',
        patch: result.patch,
        provenance: { prompt: text, explanation: result.explanation, provider, model, links: { generation: id, variation: 0 } },
      });
      // Morph engaged meanwhile: the Variation is kept in the Library, and the sound under the player's hands stays.
      const loaded = !deps.store.state.morphLocked;
      if (loaded) {
        deps.store.loadPatch(result.patch);
        deps.onLoaded?.(entry);
      }
      variation = {
        direction,
        outcome: { kind: 'ok', entryId: entry.id },
        explanation: result.explanation,
        validationReport: result.report,
        usage: result.usage,
        latencyMs: result.latencyMs,
        retries: 0,
        costEstimate: null,
      };
      patchTurn(id, (t) => ({
        ...t,
        status: 'done',
        variation: {
          ...t.variation,
          card: { name: result.patch.name, macroNames: result.patch.macros.map((m) => m.name), oscATable: result.patch.engine.oscA.table, patternMode: result.patch.pattern.mode, tempo: result.patch.tempo },
          explanation: result.explanation,
          report: result.report,
          entryId: entry.id,
          loaded,
        },
      }));
    } else {
      variation = { direction, outcome: { kind: 'failed', failure: result.failure }, validationReport: [], usage: result.usage, latencyMs: result.latencyMs, retries: 0, costEstimate: null };
      patchTurn(id, (t) => ({ ...t, status: 'failed', variation: { ...t.variation, failure: result.failure, message: result.message ?? null } }));
    }
    const record: GenerationRecord = {
      id,
      createdAt: now(),
      kind: 'new',
      text,
      provider,
      model,
      effort,
      schemaVersion: definition.schemaVersion,
      contractVersion: CONTRACT_VERSION,
      variations: [variation],
    };
    await deps.library.addGeneration(record);
  }

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    generate,
    cancel: () => controller?.abort(),
  };
}
