// Morph and Capture, app side (docs/architecture.md, State ownership, Undo / redo and Capture; docs/ui.md, Morph tab).
// The app owns the Morph state (A, B, engaged, position); the core only blends and freezes. While Morph is engaged the
// store is locked (read-only editor, undo suspended) and Patch A is the store's Patch, untouched. Leaving or Capturing
// asks the core for the frozen blend, leaves, and loads it as an ordinary Patch: one undo step.
import { decodePatchBlob } from '@otomancer/schema';
import type { Definition, PatchJson } from '@otomancer/schema';
import type { EngineHost } from '../engine/engineHost.ts';
import { patchToBlob, validatePatch } from '../validation/validate.ts';
import type { ParentProvenance, Provenance, RailItem } from '../library/entry.ts';
import type { NewEntry } from '../library/library.ts';
import { summarizeMorph } from './morphSummary.ts';
import type { MorphSummary } from './morphSummary.ts';
import type { PatchStore } from './patchStore.ts';

/** One side of a Morph: the Patch as it plays, the label it is shown under, and where it came from. */
export interface MorphSource {
  /** The Library entry it was loaded from, when it is one. */
  readonly id: string | null;
  readonly name: string;
  readonly patch: PatchJson;
  readonly provenance: Provenance;
}

export interface MorphState {
  readonly engaged: boolean;
  readonly a: MorphSource | null;
  readonly b: MorphSource | null;
  /** 0 (all A) to 1 (all B). */
  readonly position: number;
  readonly summary: MorphSummary | null;
  /** A Capture or Leave is waiting for the engine. */
  readonly busy: boolean;
  /** Why the last Capture or Leave did not happen, as text for the user. */
  readonly error: string | null;
}

export interface MorphDeps {
  readonly host: Pick<EngineHost, 'loadPatch' | 'morphEngage' | 'morphPosition' | 'morphLeave' | 'capture'>;
  readonly store: Pick<PatchStore, 'state' | 'setMorphLocked' | 'loadPatch'>;
  readonly definition: Definition;
  /** Stores a Library entry (the Library's `addEntry`). */
  readonly addCapture: (entry: NewEntry) => Promise<RailItem>;
}

export interface CaptureOutcome {
  readonly item: RailItem;
  /** Macro targets dropped per Macro because a slot would have held more than 8 (the 8 largest are kept). */
  readonly dropped: readonly number[];
}

export interface Morph {
  readonly state: MorphState;
  subscribe(listener: (state: MorphState) => void): () => void;
  /** Starts Morph with `a` (the current Patch) as A. B comes next. Creates no undo step. */
  engage(a: MorphSource): void;
  /** Picks B (loading it into the engine's second slot); the first B starts the blend at position 0. */
  setB(b: MorphSource): void;
  /** `outside`: the Plugin host moved it (docs/adr/0005) and already has it, so it is not sent back. */
  setPosition(position: number, options?: { readonly outside?: boolean }): void;
  /** Leaves Morph and keeps what is heard (nothing changes at position 0). */
  leave(): Promise<void>;
  /** Freezes the blend into a `capture` Library entry, makes it the current Patch and leaves Morph. `null`: nothing was captured, see `state.error`. */
  capture(): Promise<CaptureOutcome | null>;
  /** The instance already holds this Morph (a project reopened, a state loaded by the Plugin host): shown and locked, nothing sent. `null`: not engaged. */
  restore(restored: { readonly a: MorphSource; readonly b: MorphSource; readonly position: number } | null): void;
  /** The engine restarted: send B, the engagement and the position again. */
  resync(): void;
}

const idle: MorphState = { engaged: false, a: null, b: null, position: 0, summary: null, busy: false, error: null };

const parentOf = (s: MorphSource): ParentProvenance => ({
  name: s.name,
  ...(s.provenance.prompt ? { prompt: s.provenance.prompt } : {}),
  ...(s.provenance.refinements && s.provenance.refinements.length > 0 ? { refinements: s.provenance.refinements } : {}),
  ...(s.provenance.explanation ? { explanation: s.provenance.explanation } : {}),
  ...(s.provenance.imageReading ? { imageReading: s.provenance.imageReading } : {}),
});

/** A side of a Morph known only by its Patch (a restored Morph): labelled by the Patch's name, with no Library id or Provenance. */
export const sourceOfPatch = (patch: PatchJson): MorphSource => ({ id: null, name: patch.name, patch, provenance: {} });

export function createMorph(deps: MorphDeps): Morph {
  const { host, store, definition } = deps;
  let state = idle;
  const listeners = new Set<(s: MorphState) => void>();
  const set = (next: Partial<MorphState>) => {
    state = { ...state, ...next };
    for (const l of listeners) l(state);
  };

  /** The frozen blend as a validated Patch, named "<A> × <B>" with the dominant side's Macro names. */
  async function frozen(): Promise<{ patch: PatchJson; dropped: readonly number[] } | null> {
    const { a, b } = state;
    if (!a || !b) return null;
    const fail = (error: unknown) => {
      set({ error: String((error as Error).message ?? error) });
      return null;
    };
    let reply;
    try {
      reply = await host.capture();
    } catch (error) {
      return fail(error);
    }
    let decoded: PatchJson;
    try {
      const dominant = reply.side === 1 ? b.patch : a.patch;
      decoded = decodePatchBlob(definition, reply.patch, { name: `${a.name} × ${b.name}`, macroNames: dominant.macros.map((m: { name: string }) => m.name) });
    } catch (error) {
      return fail(error);
    }
    const checked = validatePatch(definition, decoded, 'import');
    if (!checked.ok) {
      set({ error: checked.errors.map((e) => `${e.path}: ${e.reason}`).join('; ') });
      return null;
    }
    return { patch: checked.patch, dropped: reply.dropped };
  }

  const sendB = (b: MorphSource, position: number) => {
    host.loadPatch(1, patchToBlob(definition, b.patch), b.patch);
    host.morphEngage();
    host.morphPosition(position);
  };

  /** Ends Morph; `heard` (the frozen blend) becomes the current Patch as one undo step. */
  const end = (heard?: { patch: PatchJson; keepBaseline: boolean }) => {
    if (state.b !== null) host.morphLeave();
    store.setMorphLocked(false);
    if (heard) store.loadPatch(heard.patch, { keepBaseline: heard.keepBaseline });
    set({ ...idle });
  };

  const morph: Morph = {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    engage(a) {
      if (state.engaged) return;
      store.setMorphLocked(true);
      set({ ...idle, engaged: true, a });
    },
    setB(b) {
      if (!state.engaged || !state.a) return;
      if (state.b === null) sendB(b, state.position);
      else host.loadPatch(1, patchToBlob(definition, b.patch), b.patch);
      set({ b, summary: summarizeMorph(definition, state.a.patch, b.patch), error: null });
    },
    setPosition(position, positionOptions) {
      if (!state.engaged || !Number.isFinite(position)) return;
      const p = Math.min(1, Math.max(0, position));
      if (state.b !== null && !positionOptions?.outside) host.morphPosition(p);
      set({ position: p });
    },
    async leave() {
      if (!state.engaged || state.busy) return;
      if (state.b === null || state.position === 0) {
        end();
        return;
      }
      set({ busy: true, error: null });
      const result = await frozen();
      if (!result) {
        set({ busy: false });
        return;
      }
      end({ patch: result.patch, keepBaseline: true });
    },
    async capture() {
      const { a, b, position } = state;
      if (!state.engaged || state.busy || !a || !b) return null;
      set({ busy: true, error: null });
      const result = await frozen();
      if (!result) {
        set({ busy: false });
        return null;
      }
      const parents = [a.id, b.id].filter((id): id is string => id !== null);
      const item = await deps.addCapture({
        origin: 'capture',
        patch: result.patch,
        name: result.patch.name,
        provenance: { capture: { position, parents: [parentOf(a), parentOf(b)] }, ...(parents.length > 0 ? { links: { parents } } : {}) },
      });
      end({ patch: result.patch, keepBaseline: false });
      return { item, dropped: result.dropped };
    },
    restore(restored) {
      if (restored === null) {
        store.setMorphLocked(false);
        set({ ...idle });
        return;
      }
      store.setMorphLocked(true);
      const position = Math.min(1, Math.max(0, Number.isFinite(restored.position) ? restored.position : 0));
      set({ ...idle, engaged: true, a: restored.a, b: restored.b, position, summary: summarizeMorph(definition, restored.a.patch, restored.b.patch) });
    },
    resync() {
      if (!state.engaged || !state.b) return;
      sendB(state.b, state.position);
    },
  };
  return morph;
}
