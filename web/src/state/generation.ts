// Generation, app side ([Generation contract v1](../../../docs/generation-contract.md)): composes the request, runs the
// Variation, and applies the result. A completed Variation becomes a `variation` Library entry (Provenance included)
// and the current Patch in one undo step, with Macro positions 0 (the mapping writes them); the Generation record
// is archived beside it. A failed or cancelled call changes nothing. The thread is in memory: it is the turns of this
// session, not a store.
//
// 1-4 Variations run in parallel, one call each, with distinct directions; cards keep direction order. The first to
// complete is loaded (one undo step) unless the user has already picked a card; clicking a card auditions it and adds
// no undo step. Every `ok` Variation is a Library entry. A failed card shows its class and can be retried on its own.
// `new` only: Refinement and Generation during Morph are ticket 22.
import { definition } from '@llm-synth/schema';
import type { Adapter } from '../llm/adapter.ts';
import type { PatchJson } from '@llm-synth/schema';
import { CONTRACT_VERSION, DIRECTIONS, MAX_VARIATIONS, composeRequest } from '../llm/compose.ts';
import type { Progress } from '../llm/parser.ts';
import type { GenerationRecord, VariationRecord } from '../llm/record.ts';
import { runCall } from '../llm/call.ts';
import type { CallResult } from '../llm/call.ts';
import type { FailureClass, Limits } from '../llm/variation.ts';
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

export type CardStatus = 'running' | 'ok' | 'failed' | 'cancelled';

export interface VariationView {
  readonly direction: string;
  readonly status: CardStatus;
  readonly progress: Progress;
  readonly card: Card | null;
  readonly explanation: string;
  readonly report: readonly Correction[];
  readonly failure: FailureClass | null;
  readonly message: string | null;
  /** The Library entry made for it, when it succeeded. */
  readonly entryId: string | null;
  /** It is the current Patch (it is not while Morph is engaged, and only one card of a turn is). */
  readonly loaded: boolean;
  /** Automatic retries used. */
  readonly retries: number;
  /** The call ran in unconstrained JSON mode (the schema was rejected, or the debug flag forced it). */
  readonly unconstrained: boolean;
}

export interface Turn {
  readonly id: string;
  readonly kind: 'new';
  readonly text: string;
  /** `done`: at least one Variation is usable. `failed`: every Variation failed. */
  readonly status: 'running' | 'done' | 'failed' | 'cancelled';
  readonly provider: string;
  readonly model: string;
  /** In direction order, whatever the arrival order. */
  readonly variations: readonly VariationView[];
  /** The card that is the current Patch, or null. */
  readonly selected: number | null;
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
  /** Start in unconstrained JSON mode: the model is remembered as rejecting the schema, or the debug flag is on. */
  readonly unconstrained?: boolean;
}

export interface GeneratorDeps {
  readonly library: Pick<Library, 'addEntry' | 'addGeneration'>;
  readonly store: Pick<PatchStore, 'loadPatch' | 'state'>;
  /** `null` when Generation is off (no key): nothing is called. */
  readonly resolve: () => Resolved | null;
  /** A Variation was loaded as the current Patch. */
  readonly onLoaded?: (entry: RailItem) => void;
  /** A provider rejected the schema for this model and the call switched to unconstrained mode: remember it. */
  readonly onSchemaRejected?: (provider: string, model: string) => void;
  readonly now?: () => number;
  readonly uuid?: () => string;
  /** Test seam for the retry wait. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Test seam for the call limits. */
  readonly limits?: Limits;
}

export interface Generator {
  readonly state: GeneratorState;
  subscribe(listener: (state: GeneratorState) => void): () => void;
  /** Starts a Generation of `count` (1-4) Variations. */
  generate(prompt: string, count?: number): Promise<void>;
  /** Makes a finished Variation the current Patch (auditions it): no undo step is added. Refused while Morph is engaged. */
  select(turnId: string, index: number): void;
  /** Runs a failed or cancelled Variation again (`index`), or every such one of the turn. */
  retry(turnId: string, index?: number): Promise<void>;
  /** Aborts every call in flight. */
  cancel(): void;
}

/** What the generator keeps per turn beyond the view: the Patches, entries and the record being built. */
interface TurnData {
  text: string;
  provider: string;
  model: string;
  effort: string;
  createdAt: number;
  patches: (PatchJson | undefined)[];
  entries: (RailItem | undefined)[];
  records: (VariationRecord | undefined)[];
  /** A card has been loaded or picked: later arrivals do not take over. */
  chosen: boolean;
  /** At least one load of this turn is on the undo stack. */
  loadedOnce: boolean;
  /** The record is in the archive, so a later change to it must be written even if it is now empty. */
  archived: boolean;
}

const emptyCard = (direction: string): VariationView => ({
  direction,
  status: 'running',
  progress: { stage: 'engine', engineValues: 0 },
  card: null,
  explanation: '',
  report: [],
  failure: null,
  message: null,
  entryId: null,
  loaded: false,
  retries: 0,
  unconstrained: false,
});

export function createGenerator(deps: GeneratorDeps): Generator {
  const now = deps.now ?? (() => Date.now());
  const uuid = deps.uuid ?? (() => globalThis.crypto.randomUUID());
  const listeners = new Set<(s: GeneratorState) => void>();
  const data = new Map<string, TurnData>();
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
  const patchCard = (id: string, index: number, change: (v: VariationView) => VariationView) =>
    patchTurn(id, (t) => ({ ...t, variations: t.variations.map((v, i) => (i === index ? change(v) : v)) }));

  async function generate(prompt: string, count = 1): Promise<void> {
    const text = prompt.trim();
    if (running || text === '') return;
    const resolved = deps.resolve();
    if (resolved === null) return;
    const n = Math.min(MAX_VARIATIONS, Math.max(1, Math.floor(count)));
    const id = uuid();
    data.set(id, {
      text,
      provider: resolved.provider,
      model: resolved.model,
      effort: 'low',
      createdAt: now(),
      patches: [],
      entries: [],
      records: [],
      chosen: false,
      loadedOnce: false,
      archived: false,
    });
    turns = [
      ...turns,
      { id, kind: 'new', text, status: 'running', provider: resolved.provider, model: resolved.model, variations: DIRECTIONS.slice(0, n).map((d) => emptyCard(d.id)), selected: null },
    ];
    await runBatch(id, resolved, Array.from({ length: n }, (_, i) => i));
  }

  /** Runs the given cards in parallel on one controller, then settles the turn and archives its record. */
  async function runBatch(id: string, resolved: Resolved, indices: readonly number[]): Promise<void> {
    const d = data.get(id)!;
    d.provider = resolved.provider;
    d.model = resolved.model;
    const own = new AbortController();
    controller = own;
    running = true;
    for (const i of indices) turns = turns.map((t) => (t.id === id ? { ...t, variations: t.variations.map((v, j) => (j === i ? emptyCard(v.direction) : v)) } : t));
    patchTurn(id, (t) => ({ ...t, status: 'running', provider: resolved.provider, model: resolved.model }));
    try {
      await Promise.all(indices.map((i) => runCard(id, i, resolved, own.signal)));
    } finally {
      running = false;
      controller = null;
    }
    const cards = turns.find((t) => t.id === id)!.variations;
    const status = cards.some((v) => v.status === 'ok') ? 'done' : cards.some((v) => v.status === 'failed') ? 'failed' : 'cancelled';
    patchTurn(id, (t) => ({ ...t, status }));
    // Cancelled calls leave no trace: a Generation with nothing settled is not archived.
    if (d.archived || d.records.some((r) => r !== undefined)) await archive(id);
  }

  async function runCard(id: string, index: number, resolved: Resolved, signal: AbortSignal): Promise<void> {
    const d = data.get(id)!;
    const direction = DIRECTIONS[index]!;
    let result: CallResult;
    try {
      result = await runCall({
        adapter: resolved.adapter,
        makeRequest: (unconstrained) => composeRequest({ shape: resolved.adapter.shape, model: resolved.model, prompt: d.text, direction, unconstrained }),
        signal,
        unconstrained: resolved.unconstrained === true,
        onProgress: (progress) => patchCard(id, index, (v) => ({ ...v, progress })),
        onFallback: () => {
          deps.onSchemaRejected?.(resolved.provider, resolved.model);
          patchCard(id, index, (v) => ({ ...v, unconstrained: true }));
        },
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
        ...(deps.limits ? { limits: deps.limits } : {}),
      });
    } catch (e) {
      // Cancel: the card stays as cancelled, and nothing is recorded or changed for it.
      if ((e as Error).name !== 'AbortError') throw e;
      // A retry that is cancelled supersedes the failure it was retrying.
      d.records[index] = undefined;
      patchCard(id, index, (v) => ({ ...v, status: 'cancelled' }));
      return;
    }
    if (result.ok) await applyOk(id, index, result);
    else {
      d.records[index] = { direction: direction.id, outcome: { kind: 'failed', failure: result.failure }, validationReport: [], usage: result.usage, latencyMs: result.latencyMs, retries: result.retries, costEstimate: null, ...(result.unconstrained ? { unconstrained: true } : {}) };
      patchCard(id, index, (v) => ({ ...v, status: 'failed', failure: result.failure, message: result.message ?? null, retries: result.retries, unconstrained: result.unconstrained }));
    }
  }

  /** A completed Variation: its Library entry, and the current Patch when it is the first and nothing was picked. */
  async function applyOk(id: string, index: number, result: Extract<CallResult, { ok: true }>): Promise<void> {
    const d = data.get(id)!;
    const entry = await deps.library.addEntry({
      origin: 'variation',
      patch: result.patch,
      provenance: { prompt: d.text, explanation: result.explanation, provider: d.provider, model: d.model, links: { generation: id, variation: index } },
    });
    d.patches[index] = result.patch;
    d.entries[index] = entry;
    d.records[index] = {
      direction: DIRECTIONS[index]!.id,
      outcome: { kind: 'ok', entryId: entry.id },
      explanation: result.explanation,
      validationReport: result.report,
      usage: result.usage,
      latencyMs: result.latencyMs,
      retries: result.retries,
      costEstimate: null,
      ...(result.unconstrained ? { unconstrained: true } : {}),
    };
    patchCard(id, index, (v) => ({
      ...v,
      status: 'ok',
      failure: null,
      message: null,
      card: { name: result.patch.name, macroNames: result.patch.macros.map((m) => m.name), oscATable: result.patch.engine.oscA.table, patternMode: result.patch.pattern.mode, tempo: result.patch.tempo },
      explanation: result.explanation,
      report: result.report,
      entryId: entry.id,
      retries: result.retries,
      unconstrained: result.unconstrained,
    }));
    // Morph engaged meanwhile: the Variation is kept in the Library, and the sound under the player's hands stays.
    if (!d.chosen && !deps.store.state.morphLocked) apply(id, index);
  }

  /** Makes card `index` the current Patch: the first load of a turn is the undo step, the rest replace its result. */
  function apply(id: string, index: number): void {
    const d = data.get(id)!;
    const patch = d.patches[index];
    const entry = d.entries[index];
    if (!patch || !entry) return;
    deps.store.loadPatch(patch, { replaceLast: d.loadedOnce });
    d.loadedOnce = true;
    d.chosen = true;
    deps.onLoaded?.(entry);
    patchTurn(id, (t) => ({ ...t, selected: index, variations: t.variations.map((v, i) => ({ ...v, loaded: i === index })) }));
  }

  async function archive(id: string): Promise<void> {
    const d = data.get(id)!;
    const record: GenerationRecord = {
      id,
      createdAt: d.createdAt,
      kind: 'new',
      text: d.text,
      provider: d.provider,
      model: d.model,
      effort: d.effort,
      schemaVersion: definition.schemaVersion,
      contractVersion: CONTRACT_VERSION,
      variations: d.records.filter((r): r is VariationRecord => r !== undefined),
    };
    await deps.library.addGeneration(record);
    d.archived = true;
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
    select(turnId, index) {
      if (!data.has(turnId) || deps.store.state.morphLocked) return;
      const turn = turns.find((t) => t.id === turnId);
      if (!turn || turn.variations[index]?.status !== 'ok') return;
      apply(turnId, index);
    },
    async retry(turnId, index) {
      if (running) return;
      const turn = turns.find((t) => t.id === turnId);
      if (!turn) return;
      const again = (v: VariationView | undefined) => v?.status === 'failed' || v?.status === 'cancelled';
      const indices = index !== undefined ? (again(turn.variations[index]) ? [index] : []) : turn.variations.flatMap((v, i) => (again(v) ? [i] : []));
      if (indices.length === 0) return;
      const resolved = deps.resolve();
      if (resolved === null) return;
      await runBatch(turnId, resolved, indices);
    },
    cancel: () => controller?.abort(),
  };
}
