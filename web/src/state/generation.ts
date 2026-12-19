// Generation, app side ([Generation contract v1](../../../docs/generation-contract.md)): composes the request, runs the
// Variation, and applies the result. A completed Variation becomes a `variation` Library entry (Provenance included)
// and the current Patch in one undo step, with Macro positions 0 (the mapping writes them); the Generation record
// is archived beside it. A failed or cancelled call changes nothing. The thread is in memory: it is the turns of this
// session, not a store.
//
// 1-4 Variations run in parallel, one call each, with distinct directions; cards keep direction order. The first to
// complete is loaded (one undo step) unless the user has already picked a card; clicking a card auditions it and adds
// no undo step. Every `ok` Variation is a Library entry. A failed card shows its class and can be retried on its own.
//
// Refinement ([Refinement](../../../docs/generation-contract.md#refinement)) is the same machine with a Patch to start from:
// the request carries it and its text chain, undeclared Macro and Pattern changes are restored, and the card lists what
// changed. While Morph is engaged the composer targets B ([Generation during Morph](../../../docs/generation-contract.md#generation-during-morph)):
// the first Variation replaces B, clicking a card makes it B, a Refinement refines B, and none of it is an undo step.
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
import { chainAfter, diffPatches, refinementInput } from '../llm/refine.ts';
import type { Changes, RefineSource } from '../llm/refine.ts';
import { coverOf } from './cover.ts';
import type { Cover } from './cover.ts';
import type { MorphSource } from './morph.ts';
import type { PatchStore } from './patchStore.ts';

/** What a Variation card shows ([UI v1, Generate mode](../../../docs/ui.md#generate-mode)). */
export interface Card {
  readonly name: string;
  readonly macroNames: readonly string[];
  readonly oscATable: string;
  readonly patternMode: string;
  readonly tempo: number;
  /** The procedural cover, from the Patch's values. */
  readonly cover: Cover;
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
  /** The provider's own words about a failure, untranslated; the app's English error text is never shown. */
  readonly providerText: string | null;
  /** The Library entry made for it, when it succeeded. */
  readonly entryId: string | null;
  /** It is the current Patch (it is not while Morph is engaged, and only one card of a turn is). */
  readonly loaded: boolean;
  /** Automatic retries used. */
  readonly retries: number;
  /** A Refinement's result: what changed from the Patch refined, before -> after. */
  readonly changes: Changes | null;
  /** The call ran in unconstrained JSON mode (the schema was rejected, or the debug flag forced it). */
  readonly unconstrained: boolean;
}

export interface Turn {
  readonly id: string;
  readonly kind: 'new' | 'refinement';
  /** The Prompt, or the Refinement instruction. */
  readonly text: string;
  /** A Refinement: the label name of the Patch refined. */
  readonly sourceName: string | null;
  /** Where the result goes: the current Patch (A), or B while Morph is engaged. */
  readonly target: 'a' | 'b';
  /** `done`: at least one Variation is usable. `failed`: every Variation failed. */
  readonly status: 'running' | 'done' | 'failed' | 'cancelled';
  readonly provider: string;
  readonly model: string;
  /** It went to a server on this computer. */
  readonly local: boolean;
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
  /** What a schema rejection is remembered under, when `provider` does not identify the server (a saved endpoint's id). */
  readonly rememberAs?: string;
  /** The server is on this computer: a failure to reach it has its own explanation. */
  readonly local?: boolean;
}

export interface GeneratorDeps {
  readonly library: Pick<Library, 'addEntry' | 'addGeneration'>;
  readonly store: Pick<PatchStore, 'loadPatch' | 'state'>;
  /** Morph, when the app has one: while it is engaged a Generation targets B, and no Patch is loaded. */
  readonly morph?: { readonly engaged: () => boolean; readonly setB: (b: MorphSource) => void };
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
  /** Starts a Refinement of `source` with `count` (1-4) Variations. */
  refine(source: RefineSource, instruction: string, count?: number): Promise<void>;
  /** Makes a finished Variation the current Patch (auditions it): no undo step is added. While Morph is engaged it makes it B. */
  select(turnId: string, index: number): void;
  /** Runs a failed or cancelled Variation again (`index`), or every such one of the turn. */
  retry(turnId: string, index?: number): Promise<void>;
  /** Aborts every call in flight. */
  cancel(): void;
}

/** What the generator keeps per turn beyond the view: the Patches, entries and the record being built. */
interface TurnData {
  kind: 'new' | 'refinement';
  /** The Refinement's starting point, as given. */
  source: RefineSource | null;
  /** Morph was engaged when the Generation started: the result is for B. */
  targetB: boolean;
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
  providerText: null,
  entryId: null,
  loaded: false,
  retries: 0,
  changes: null,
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

  const generate = (prompt: string, count = 1) => start(null, prompt, count);
  const refine = (source: RefineSource, instruction: string, count = 1) => start(source, instruction, count);

  async function start(source: RefineSource | null, input: string, count: number): Promise<void> {
    const text = input.trim();
    if (running || text === '') return;
    const resolved = deps.resolve();
    if (resolved === null) return;
    const n = Math.min(MAX_VARIATIONS, Math.max(1, Math.floor(count)));
    const id = uuid();
    const targetB = deps.morph?.engaged() === true;
    data.set(id, {
      kind: source ? 'refinement' : 'new',
      source,
      targetB,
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
      { id, kind: source ? 'refinement' : 'new', text, sourceName: source?.name ?? null, target: targetB ? 'b' : 'a', status: 'running', provider: resolved.provider, model: resolved.model, local: resolved.local === true, variations: DIRECTIONS.slice(0, n).map((d) => emptyCard(d.id)), selected: null },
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
    patchTurn(id, (t) => ({ ...t, status: 'running', provider: resolved.provider, model: resolved.model, local: resolved.local === true }));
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
    const refinement = d.source ? refinementInput(d.source) : null;
    try {
      result = await runCall({
        adapter: resolved.adapter,
        makeRequest: (unconstrained) => composeRequest({ shape: resolved.adapter.shape, model: resolved.model, prompt: d.text, direction, unconstrained, ...(refinement ? { refinement } : {}) }),
        ...(refinement ? { refinement: { base: refinement.patch } } : {}),
        signal,
        unconstrained: resolved.unconstrained === true || !resolved.adapter.capabilities.constrainedOutput(resolved.model),
        onProgress: (progress) => patchCard(id, index, (v) => ({ ...v, progress })),
        onFallback: (lasting) => {
          if (lasting) deps.onSchemaRejected?.(resolved.rememberAs ?? resolved.provider, resolved.model);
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
      patchCard(id, index, (v) => ({ ...v, status: 'failed', failure: result.failure, providerText: result.providerText ?? null, retries: result.retries, unconstrained: result.unconstrained }));
    }
  }

  /** A completed Variation: its Library entry, and the current Patch when it is the first and nothing was picked. */
  async function applyOk(id: string, index: number, result: Extract<CallResult, { ok: true }>): Promise<void> {
    const d = data.get(id)!;
    const chain = d.source ? chainAfter(d.source, d.text) : null;
    const entry = await deps.library.addEntry({
      origin: 'variation',
      patch: result.patch,
      provenance: {
        ...(chain ? { ...(chain.prompt !== undefined ? { prompt: chain.prompt } : {}), refinements: chain.refinements } : { prompt: d.text }),
        explanation: result.explanation,
        provider: d.provider,
        model: d.model,
        links: { generation: id, variation: index, ...(d.source?.entryId ? { source: d.source.entryId } : {}) },
      },
    });
    d.patches[index] = result.patch;
    d.entries[index] = entry;
    d.records[index] = {
      direction: DIRECTIONS[index]!.id,
      outcome: { kind: 'ok', entryId: entry.id },
      explanation: result.explanation,
      validationReport: result.report,
      ...(result.changesMacros !== undefined ? { changesMacros: result.changesMacros, changesPattern: result.changesPattern === true } : {}),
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
      providerText: null,
      card: { name: result.patch.name, macroNames: result.patch.macros.map((m) => m.name), oscATable: result.patch.engine.oscA.table, patternMode: result.patch.pattern.mode, tempo: result.patch.tempo, cover: coverOf(result.patch) },
      explanation: result.explanation,
      report: result.report,
      entryId: entry.id,
      retries: result.retries,
      changes: d.source ? diffPatches(definition, refinementInput(d.source).patch, result.patch) : null,
      unconstrained: result.unconstrained,
    }));
    // A Generation for B goes to B while Morph is still engaged. Otherwise, with Morph engaged meanwhile, the Variation
    // is kept in the Library and the sound under the player's hands stays.
    const wanted = d.targetB ? deps.morph?.engaged() === true : !deps.store.state.morphLocked;
    if (!d.chosen && wanted) apply(id, index);
  }

  /**
   * Makes card `index` the current Patch: the first load of a turn is the undo step, the rest replace its result. While
   * Morph is engaged it becomes B instead, which is never an undo step (undo is suspended).
   */
  function apply(id: string, index: number): void {
    const d = data.get(id)!;
    const patch = d.patches[index];
    const entry = d.entries[index];
    if (!patch || !entry) return;
    if (deps.morph?.engaged() === true) deps.morph.setB({ id: entry.id, name: entry.name, patch, provenance: entry.provenance });
    else {
      deps.store.loadPatch(patch, { replaceLast: d.loadedOnce });
      d.loadedOnce = true;
      deps.onLoaded?.(entry);
    }
    d.chosen = true;
    patchTurn(id, (t) => ({ ...t, selected: index, variations: t.variations.map((v, i) => ({ ...v, loaded: i === index })) }));
  }

  async function archive(id: string): Promise<void> {
    const d = data.get(id)!;
    const record: GenerationRecord = {
      id,
      createdAt: d.createdAt,
      kind: d.kind,
      text: d.text,
      ...(d.source && (d.source.entryId || d.source.provenance.links?.generation)
        ? { source: { ...(d.source.entryId ? { entryId: d.source.entryId } : {}), ...(d.source.provenance.links?.generation ? { generationId: d.source.provenance.links.generation } : {}) } }
        : {}),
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
    refine,
    select(turnId, index) {
      if (!data.has(turnId) || (deps.store.state.morphLocked && deps.morph?.engaged() !== true)) return;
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
