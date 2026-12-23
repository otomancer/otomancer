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
import { definition } from '@otomancer/schema';
import type { Adapter, LlmRequest } from '../llm/adapter.ts';
import type { PatchJson } from '@otomancer/schema';
import { DIRECTIONS, IMAGE_CONTRACT_VERSION, MAX_VARIATIONS } from '../llm/compose.ts';
import { fanOut } from '../llm/fanOut.ts';
import type { Progress } from '../llm/parser.ts';
import { generationRecord, variationRecord } from '../llm/record.ts';
import type { VariationRecord } from '../llm/record.ts';
import type { CallResult } from '../llm/call.ts';
import type { FailureClass, Limits } from '../llm/variation.ts';
import type { Correction } from '../validation/validate.ts';
import type { LevelResult } from '../loudness/level.ts';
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
  /** The model's reading of the Reference image, for an image Generation; null otherwise. */
  readonly imageReading: string | null;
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
  /** The Generation has a Reference image (the turn's `text` may then be empty). */
  readonly image: boolean;
  /** The Generation's one thumbnail (base64 JPEG), for the thread; null without an image. */
  readonly thumbnail: string | null;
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
  /** The Plugin's window was closed during this Generation, which cancelled it: restored from the instance when a window opens again. */
  readonly interrupted?: boolean;
}

/** What the Plugin's instance keeps of a Generation in flight, to show it as interrupted if the window closes ([Plugin window](../../../docs/plugin-window.md)). */
export interface RunningNote {
  readonly id: string;
  readonly kind: 'new' | 'refinement';
  readonly text: string;
  readonly sourceName: string | null;
  readonly target: 'a' | 'b';
  readonly provider: string;
  readonly model: string;
  readonly local: boolean;
  readonly count: number;
  /** The Generation had a Reference image. Only the fact: the image stays in the page, and the note is capped at 64 KB. */
  readonly image: boolean;
}

/** The turn as the text the instance keeps; never the key, and no Patch. */
export function runningNote(turn: Turn): string {
  const note: RunningNote = { id: turn.id, kind: turn.kind, text: turn.text, sourceName: turn.sourceName, target: turn.target, provider: turn.provider, model: turn.model, local: turn.local, count: turn.variations.length, image: turn.image };
  return JSON.stringify(note);
}

/** The note read back, or null when it is not one (the instance only keeps text, so anything may come). */
export function parseRunningNote(text: string): RunningNote | null {
  try {
    const n = JSON.parse(text) as Partial<Record<keyof RunningNote, unknown>> | null;
    if (n === null || typeof n !== 'object') return null;
    const ok =
      typeof n.id === 'string' && (n.kind === 'new' || n.kind === 'refinement') && typeof n.text === 'string' && (n.sourceName === null || typeof n.sourceName === 'string') && (n.target === 'a' || n.target === 'b') &&
      typeof n.provider === 'string' && typeof n.model === 'string' && typeof n.local === 'boolean' && typeof n.count === 'number' && Number.isInteger(n.count) && n.count >= 1 && n.count <= MAX_VARIATIONS && (n.image === undefined || typeof n.image === 'boolean');
    // a note from before the field existed is a turn without an image
    return ok ? ({ ...(n as unknown as RunningNote), image: n.image === true }) : null;
  } catch {
    return null;
  }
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

/** The prepared copy of a Reference image, as the request carries it. It stays in memory for Retry. */
export type GenerationImage = NonNullable<LlmRequest['image']>;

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
  /** The UI language's name in English, for an image Generation with no Prompt; English when absent. */
  readonly uiLanguage?: () => string;
  /** The level correction on the LLM path ([Loudness window](../../../docs/testing.md#loudness-window-where-it-is-enforced)); none: Variations are shown as they came. */
  readonly levelling?: (patch: PatchJson) => Promise<LevelResult>;
}

export interface Generator {
  readonly state: GeneratorState;
  subscribe(listener: (state: GeneratorState) => void): () => void;
  /** Starts a Generation of `count` (1-4) Variations, from a Prompt, a Reference image (prepared JPEG), or both. */
  generate(prompt: string, count?: number, image?: GenerationImage, thumbnail?: string): Promise<void>;
  /** Starts a Refinement of `source` with `count` (1-4) Variations. */
  refine(source: RefineSource, instruction: string, count?: number): Promise<void>;
  /** Makes a finished Variation the current Patch (auditions it): no undo step is added. While Morph is engaged it makes it B. */
  select(turnId: string, index: number): void;
  /** Runs a failed or cancelled Variation again (`index`), or every such one of the turn. */
  retry(turnId: string, index?: number): Promise<void>;
  /** Aborts every call in flight. */
  cancel(): void;
  /** Adds the turn of a Generation that a closed window cancelled, as interrupted. It changes nothing else and cannot be run again. */
  restoreInterrupted(note: RunningNote): void;
}

/** What the generator keeps per turn beyond the view: the Patches, entries and the record being built. */
interface TurnData {
  /** The Refinement's starting point, as given. */
  source: RefineSource | null;
  /** Morph was engaged when the Generation started: the result is for B. */
  targetB: boolean;
  text: string;
  /** The Reference image, kept for Retry within the session. */
  image: GenerationImage | null;
  /** The thumbnail of that image, written once into the Generation record. */
  thumbnail: string | null;
  provider: string;
  model: string;
  effort: 'low' | 'medium' | 'high';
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
  imageReading: null,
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

  const generate = (prompt: string, count = 1, image?: GenerationImage, thumbnail?: string) => start(null, prompt, count, image ?? null, thumbnail ?? null);
  const refine = (source: RefineSource, instruction: string, count = 1) => start(source, instruction, count, null, null);

  async function start(source: RefineSource | null, input: string, count: number, image: GenerationImage | null, thumbnail: string | null): Promise<void> {
    const text = input.trim();
    if (running || (text === '' && image === null)) return;
    const resolved = deps.resolve();
    if (resolved === null) return;
    // An image is never dropped silently: a provider that places none does not start the Generation (the UI does not offer it).
    if (image !== null && !resolved.adapter.capabilities.images) return;
    const n = Math.min(MAX_VARIATIONS, Math.max(1, Math.floor(count)));
    const id = uuid();
    const targetB = deps.morph?.engaged() === true;
    data.set(id, {
      source,
      targetB,
      text,
      image,
      thumbnail: image !== null ? thumbnail : null,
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
      { id, kind: source ? 'refinement' : 'new', text, image: image !== null, thumbnail: image !== null ? thumbnail : null, sourceName: source?.name ?? null, target: targetB ? 'b' : 'a', status: 'running', provider: resolved.provider, model: resolved.model, local: resolved.local === true, variations: DIRECTIONS.slice(0, n).map((d) => emptyCard(d.id)), selected: null },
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
      await runCards(id, indices, resolved, own.signal);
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

  async function runCards(id: string, indices: readonly number[], resolved: Resolved, signal: AbortSignal): Promise<void> {
    const d = data.get(id)!;
    const refinement = d.source ? refinementInput(d.source) : null;
    await fanOut(
      {
        adapter: resolved.adapter,
        model: resolved.model,
        text: d.text,
        effort: d.effort,
        ...(d.image ? { image: d.image, uiLanguage: deps.uiLanguage?.() ?? 'English' } : {}),
        ...(refinement ? { refinement } : {}),
        unconstrained: resolved.unconstrained === true,
        signal,
        onProgress: (index, progress) => patchCard(id, index, (v) => ({ ...v, progress })),
        onFallback: (index, lasting) => {
          if (lasting) deps.onSchemaRejected?.(resolved.rememberAs ?? resolved.provider, resolved.model);
          patchCard(id, index, (v) => ({ ...v, unconstrained: true }));
        },
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
        ...(deps.limits ? { limits: deps.limits } : {}),
        ...(deps.levelling ? { levelling: deps.levelling } : {}),
      },
      indices,
      async (index, result) => {
        // Cancel: the card stays as cancelled, and nothing is recorded or changed for it.
        if (result === null) {
          // A retry that is cancelled supersedes the failure it was retrying.
          d.records[index] = undefined;
          patchCard(id, index, (v) => ({ ...v, status: 'cancelled' }));
        } else if (result.ok) await applyOk(id, index, result);
        else {
          d.records[index] = variationRecord(index, result, null);
          patchCard(id, index, (v) => ({ ...v, status: 'failed', failure: result.failure, providerText: result.providerText ?? null, retries: result.retries, unconstrained: result.unconstrained }));
        }
      },
    );
  }

  /** A completed Variation: its Library entry, and the current Patch when it is the first and nothing was picked. */
  async function applyOk(id: string, index: number, result: Extract<CallResult, { ok: true }>): Promise<void> {
    const d = data.get(id)!;
    const chain = d.source ? chainAfter(d.source, d.text) : null;
    const entry = await deps.library.addEntry({
      origin: 'variation',
      patch: result.patch,
      provenance: {
        ...(chain ? { ...(chain.prompt !== undefined ? { prompt: chain.prompt } : {}), refinements: chain.refinements } : d.text !== '' ? { prompt: d.text } : {}),
        explanation: result.explanation,
        ...(result.imageReading ? { imageReading: result.imageReading } : chain && d.source?.provenance.imageReading ? { imageReading: d.source.provenance.imageReading } : {}),
        provider: d.provider,
        model: d.model,
        links: { generation: id, variation: index, ...(d.source?.entryId ? { source: d.source.entryId } : {}) },
      },
    });
    d.patches[index] = result.patch;
    d.entries[index] = entry;
    d.records[index] = variationRecord(index, result, entry.id);
    patchCard(id, index, (v) => ({
      ...v,
      status: 'ok',
      failure: null,
      providerText: null,
      card: { name: result.patch.name, macroNames: result.patch.macros.map((m) => m.name), oscATable: result.patch.engine.oscA.table, patternMode: result.patch.pattern.mode, tempo: result.patch.tempo, cover: coverOf(result.patch) },
      explanation: result.explanation,
      imageReading: result.imageReading ?? null,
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
    const record = generationRecord({ id, createdAt: d.createdAt, text: d.text, source: d.source, provider: d.provider, model: d.model, effort: d.effort, ...(d.image ? { imageContractVersion: IMAGE_CONTRACT_VERSION } : {}), ...(d.thumbnail !== null ? { thumbnail: d.thumbnail } : {}), variations: d.records });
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
    restoreInterrupted(note) {
      if (turns.some((t) => t.id === note.id)) return;
      turns = [
        ...turns,
        { id: note.id, kind: note.kind, text: note.text, image: note.image, thumbnail: null, sourceName: note.sourceName, target: note.target, status: 'cancelled', provider: note.provider, model: note.model, local: note.local, variations: DIRECTIONS.slice(0, note.count).map((d) => ({ ...emptyCard(d.id), status: 'cancelled' as const })), selected: null, interrupted: true },
      ];
      publish();
    },
    async retry(turnId, index) {
      if (running || !data.has(turnId)) return; // a restored turn has nothing to run again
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
