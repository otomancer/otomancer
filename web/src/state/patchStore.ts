// The app's single source of truth for the current Patch (docs/architecture.md, State ownership and Undo / redo).
// The Patch is an immutable value; edits make new ones and tell the engine, which never owns state.
// The undo stack holds one step per gesture, as before/after Patch snapshots.
import { findParam } from '@otomancer/schema';
import type { Definition, PatchJson } from '@otomancer/schema';
import { patchToBlob, validatePatch } from '../validation/validate.ts';
import { assignOffset, removeTarget, renameMacro, setTargetAmount } from './macros.ts';
import type { MacroRefusal } from './macros.ts';
import { addChordInterval, removeChordInterval, setChordInterval, setPatternField, setStepCount, setStepValue, setTempo } from './pattern.ts';
import type { Lane, PatternField } from './pattern.ts';
import { normalizeValue, paramValue, toEngineValue, withParam } from './params.ts';
import type { ParamValue } from './params.ts';

/** The slice of EngineHost the store uses. */
export interface PatchSink {
  setParam(id: number, value: number): void;
  setMacro(index: number, value: number): void;
  loadPatch(slot: 0, patch: ArrayBuffer, source?: PatchJson): void;
  /** The tempo lock's tempo; 0 clears it. */
  setTempoOverride(bpm: number): void;
  setLatch(on: boolean): void;
  /**
   * A host that keeps the Patch itself (the Plugin's instance, which saves it with the project) is given the whole Patch, with the
   * binary form the engine plays, when an edit ends: a parameter drag, a Macro rename. Absent in the web app.
   */
  commitEdit?(blob: ArrayBuffer, patch: PatchJson): void;
}

export interface PatchState {
  readonly patch: PatchJson;
  /** The Patch differs from the one that was loaded. */
  readonly edited: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** The tempo in force: the locked tempo, else the Patch's. */
  readonly tempo: number;
  /** Tempo lock (an app setting): a Patch load keeps the current tempo. */
  readonly tempoLock: boolean;
  /** Latch, a runtime performance control: never stored, never undone. */
  readonly latch: boolean;
  /** Morph is engaged: the editor is read-only and undo and redo are suspended (docs/architecture.md, Undo / redo). */
  readonly morphLocked: boolean;
  /** Moves whenever the undo stack changes (a step made, undone, redone, or the history restored); never for a Macro position. */
  readonly historyRevision: number;
}

export interface LoadOptions {
  /** Leaving Morph: the Patch is what was heard, not a saved sound, so the "edited" baseline stays where it was. */
  readonly keepBaseline?: boolean;
  /**
   * Auditioning a Generation's other Variation: when the last undo step is the previous load (nothing edited since), that
   * step's result is replaced instead of a step being added. Otherwise it is a normal load.
   */
  readonly replaceLast?: boolean;
  /** The change came from outside the app (the EngineHost already has it): it is not sent back. */
  readonly outside?: boolean;
}

interface Step {
  readonly before: PatchJson;
  readonly after: PatchJson;
  /** A Patch load: its snapshots carry Macro positions that were replaced on purpose, so they are restored as stored. */
  readonly replacesMacros: boolean;
  /** The "edited" baseline before and after the step: only a Patch load moves it. */
  readonly baselineBefore: PatchJson;
  readonly baselineAfter: PatchJson;
}

export interface PatchStoreOptions {
  readonly host: PatchSink;
  readonly definition: Definition;
  readonly initial: PatchJson;
  /** Tempo lock at start (the saved app setting). */
  readonly tempoLock?: boolean;
  /** Called when the lock is switched, so the app can save the setting. */
  readonly onTempoLockChange?: (on: boolean) => void;
  /** Steps kept; the oldest are dropped. Default 200. */
  readonly maxHistory?: number;
}

export interface PatchStore {
  readonly state: PatchState;
  subscribe(listener: (state: PatchState) => void): () => void;
  /** Applies one parameter edit now. Edits up to the next `endGesture` form one undo step. */
  setParam(id: string, value: unknown): void;
  /** Ends the gesture in progress (a drag released, a discrete control changed). */
  endGesture(): void;
  /** Makes `patch` the current Patch, as one undo step. The Patch must already have passed `validation`. Refused while Morph is locked. */
  loadPatch(patch: PatchJson, options?: LoadOptions): void;
  /**
   * Morph engaged (true) or left (false). While locked every edit and every load is refused and undo and redo do nothing
   * (the stack is kept); Macro positions still move, because one position drives both sides.
   */
  setMorphLocked(locked: boolean): void;
  /** A Macro position: a performance control, never an undo step and never an edit. */
  setMacroPosition(index: number, value: number, options?: { readonly outside?: boolean }): void;
  /**
   * Arm-and-move: the parameter `id` was moved to `moved`, which becomes an offset of Macro `index` while the base stays.
   * Part of the gesture in progress. Refused (and nothing changes) for a non-float parameter or a Macro with 8 targets.
   */
  assignMacroOffset(index: number, id: string, moved: unknown): 'ok' | MacroRefusal | 'locked';
  /** Sets the amount (-100..+100 %) of a Macro's existing target; part of the gesture in progress. */
  setMacroTargetAmount(index: number, id: string, amount: number): void;
  /** Removes a target, as one undo step. */
  removeMacroTarget(index: number, id: string): void;
  /** Renames a Macro (cut to 24 characters; empty shows "Macro n"); part of the gesture in progress. */
  renameMacro(index: number, name: string): void;
  /** Sets the Tempo (40..240 BPM). While the tempo lock is on it moves the lock instead of the Patch. */
  setTempo(bpm: number): void;
  setTempoLock(on: boolean): void;
  /** Latch on/off: runtime state, sent to the engine. */
  setLatch(on: boolean): void;
  /** Pattern edits: each is part of the gesture in progress and reaches the engine as the whole Patch. */
  setPatternField(field: PatternField, value: unknown): void;
  setChordInterval(index: number, value: number): void;
  addChordInterval(): void;
  removeChordInterval(index: number): void;
  setStepCount(count: number): void;
  setStepValue(step: number, lane: Lane, value: number): void;
  /** The current Patch was saved to the Library: it becomes the baseline of the "edited" marker. Not an undo step. */
  markSaved(): void;
  undo(): void;
  redo(): void;
  /**
   * The undo and redo stacks as text, for a host that keeps them while the UI is closed (the Plugin, ADR 0005). Each Patch is in it
   * once. Opaque to the host; only `restoreHistory` reads it.
   */
  history(): string;
  /**
   * Takes back what `history` gave, on a store that starts from the Patch the instance holds. If that Patch is not the one the stack
   * ended on (the instance changed meanwhile), the change is one more step. Text that cannot be read, or holds a Patch that fails
   * validation, is refused and changes nothing.
   */
  restoreHistory(text: string): boolean;
}

const HISTORY_VERSION = 1;
/** A step in the history text, its Patches by index: b/a = before/after, m = replacesMacros, lb/la = baselineBefore/baselineAfter. */
interface StepJson {
  readonly b: number;
  readonly a: number;
  readonly m: boolean;
  readonly lb: number;
  readonly la: number;
}

/** Whether two Patches are the same sound. Macro positions are performance controls, so they do not count. */
const samePatch = (a: PatchJson, b: PatchJson): boolean => {
  if (a === b) return true;
  const masked = (p: PatchJson) => JSON.stringify({ ...p, macros: p.macros.map((m) => ({ ...m, value: 0 })) });
  return masked(a) === masked(b);
};

export function createPatchStore(options: PatchStoreOptions): PatchStore {
  const { host, definition } = options;
  const maxHistory = options.maxHistory ?? 200;

  let patch = options.initial;
  let loaded = options.initial; // the baseline of the "edited" marker
  let gestureStart: PatchJson | null = null;
  let past: Step[] = [];
  let future: Step[] = [];
  let edited = false;
  let lastLoad: Step | null = null;
  const listeners = new Set<(state: PatchState) => void>();

  let lockedTempo: number | null = options.tempoLock ? options.initial.tempo : null;
  let latch = false;
  let locked = false;
  let revision = 0;

  const snapshot = (): PatchState => ({
    patch,
    edited,
    canUndo: !locked && past.length > 0,
    canRedo: !locked && future.length > 0,
    morphLocked: locked,
    tempo: lockedTempo ?? patch.tempo,
    tempoLock: lockedTempo !== null,
    latch,
    historyRevision: revision,
  });
  let state = snapshot();
  const publish = () => {
    edited = !samePatch(patch, loaded);
    state = snapshot();
    for (const l of listeners) l(state);
  };

  const sendWhole = () => host.loadPatch(0, patchToBlob(definition, patch), patch);
  const push = (step: Step) => {
    past.push(step);
    if (past.length > maxHistory) past = past.slice(past.length - maxHistory);
    future = [];
    revision++;
  };

  /** Restores a snapshot; the live Macro positions go over it unless the step replaced them. */
  const restore = (snap: PatchJson, replacesMacros: boolean) => {
    patch = replacesMacros ? snap : { ...snap, macros: snap.macros.map((m, i) => ({ ...m, value: patch.macros[i]!.value })) };
    sendWhole();
  };

  /** Replaces the Patch with an edited one: part of the gesture; `tellEngine` sends it whole (a Macro rename needs no send). */
  const editPatch = (next: PatchJson, tellEngine: boolean) => {
    if (locked || next === patch) return;
    gestureStart ??= patch;
    patch = next;
    if (tellEngine) sendWhole();
    publish();
  };

  /** A Tempo or Pattern edit: part of the gesture; the engine gets the whole Patch. */
  const editPattern = (next: PatchJson) => editPatch(next, true);

  const store: PatchStore = {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setParam(id, raw) {
      if (locked) return;
      const spec = findParam(id);
      const value = normalizeValue(spec, raw) as ParamValue | undefined;
      if (value === undefined) return;
      if (value === paramValue(patch, id)) return;
      gestureStart ??= patch;
      patch = withParam(patch, id, value);
      host.setParam(spec.num, toEngineValue(spec, value));
      publish();
    },
    endGesture() {
      const start = gestureStart;
      gestureStart = null;
      if (start === null || samePatch(start, patch)) {
        publish();
        return;
      }
      push({ before: start, after: patch, replacesMacros: false, baselineBefore: loaded, baselineAfter: loaded });
      publish();
      host.commitEdit?.(patchToBlob(definition, patch), patch);
    },
    setMorphLocked(on) {
      if (on === locked) return;
      store.endGesture();
      locked = on;
      publish();
    },
    loadPatch(next, loadOptions) {
      if (locked) return;
      store.endGesture();
      const before = patch;
      const baseline = loadOptions?.keepBaseline ? loaded : next;
      const last = past.at(-1);
      if (loadOptions?.replaceLast && last !== undefined && last === lastLoad && future.length === 0 && samePatch(patch, last.after)) {
        lastLoad = past[past.length - 1] = { ...last, after: next, baselineAfter: baseline };
        revision++;
      } else {
        lastLoad = { before, after: next, replacesMacros: true, baselineBefore: loaded, baselineAfter: baseline };
        push(lastLoad);
      }
      patch = next;
      loaded = baseline;
      if (!loadOptions?.outside) sendWhole();
      publish();
    },
    setMacroPosition(index, value, positionOptions) {
      const macro = patch.macros[index];
      if (!macro || !Number.isFinite(value)) return;
      const v = Math.min(1, Math.max(0, value));
      if (macro.value === v) return;
      patch = { ...patch, macros: patch.macros.map((m, i) => (i === index ? { ...m, value: v } : m)) };
      if (!positionOptions?.outside) host.setMacro(index, v);
      publish();
    },
    assignMacroOffset(index, id, moved) {
      if (locked) return 'locked';
      const result = assignOffset(patch, index, id, moved as ParamValue, paramValue(patch, id));
      if ('refused' in result) return result.refused;
      editPatch(result.patch, true);
      return 'ok';
    },
    setMacroTargetAmount(index, id, amount) {
      editPatch(setTargetAmount(patch, index, id, amount), true);
    },
    removeMacroTarget(index, id) {
      if (locked) return;
      store.endGesture();
      editPatch(removeTarget(patch, index, id), true);
      store.endGesture();
    },
    renameMacro(index, name) {
      editPatch(renameMacro(patch, index, name), false);
    },
    setTempo(bpm) {
      if (locked) return;
      if (lockedTempo !== null) {
        const next = setTempo({ ...patch, tempo: lockedTempo }, bpm).tempo;
        if (next === lockedTempo) return;
        lockedTempo = next;
        host.setTempoOverride(next);
        publish();
        return;
      }
      editPattern(setTempo(patch, bpm));
    },
    setTempoLock(on) {
      if (on === (lockedTempo !== null)) return;
      lockedTempo = on ? patch.tempo : null;
      host.setTempoOverride(lockedTempo ?? 0);
      options.onTempoLockChange?.(on);
      publish();
    },
    setLatch(on) {
      if (on === latch) return;
      latch = on;
      host.setLatch(on);
      publish();
    },
    setPatternField: (field, value) => editPattern(setPatternField(patch, field, value)),
    setChordInterval: (index, value) => editPattern(setChordInterval(patch, index, value)),
    addChordInterval: () => editPattern(addChordInterval(patch)),
    removeChordInterval: (index) => editPattern(removeChordInterval(patch, index)),
    setStepCount: (count) => editPattern(setStepCount(patch, count)),
    setStepValue: (step, lane, value) => editPattern(setStepValue(patch, step, lane, value)),
    markSaved() {
      if (locked) return;
      store.endGesture();
      loaded = patch;
      publish();
    },
    undo() {
      if (locked) return;
      store.endGesture();
      const step = past.pop();
      if (!step) return;
      future.push(step);
      revision++;
      loaded = step.baselineBefore;
      restore(step.before, step.replacesMacros);
      publish();
    },
    redo() {
      if (locked) return;
      store.endGesture();
      const step = future.pop();
      if (!step) return;
      past.push(step);
      revision++;
      loaded = step.baselineAfter;
      restore(step.after, step.replacesMacros);
      publish();
    },
    history() {
      const patches: PatchJson[] = [];
      const index = new Map<PatchJson, number>();
      const at = (p: PatchJson): number => {
        let i = index.get(p);
        if (i === undefined) index.set(p, (i = patches.push(p) - 1));
        return i;
      };
      const encode = (s: Step): StepJson => ({ b: at(s.before), a: at(s.after), m: s.replacesMacros, lb: at(s.baselineBefore), la: at(s.baselineAfter) });
      const encodedPast = past.map(encode);
      const encodedFuture = future.map(encode);
      return JSON.stringify({ v: HISTORY_VERSION, patches, current: at(patch), loaded: at(loaded), past: encodedPast, future: encodedFuture });
    },
    restoreHistory(text) {
      try {
        const data = JSON.parse(text) as { v?: unknown; patches?: unknown; current?: unknown; loaded?: unknown; past?: unknown; future?: unknown };
        if (data === null || typeof data !== 'object' || data.v !== HISTORY_VERSION || !Array.isArray(data.patches) || !Array.isArray(data.past) || !Array.isArray(data.future)) return false;
        const patches: PatchJson[] = [];
        for (const raw of data.patches) {
          const checked = validatePatch(definition, raw, 'import');
          if (!checked.ok) return false;
          patches.push(checked.patch);
        }
        const get = (i: unknown): PatchJson => {
          const p = typeof i === 'number' ? patches[i] : undefined;
          if (p === undefined) throw new Error('bad index');
          return p;
        };
        const decode = (raw: unknown): Step => {
          const s = raw as StepJson;
          return { before: get(s.b), after: get(s.a), replacesMacros: s.m === true, baselineBefore: get(s.lb), baselineAfter: get(s.la) };
        };
        const restoredPast = (data.past as unknown[]).map(decode);
        const restoredFuture = (data.future as unknown[]).map(decode);
        const savedCurrent = get(data.current);
        const savedLoaded = get(data.loaded);
        store.endGesture();
        lastLoad = null;
        if (samePatch(savedCurrent, patch)) {
          past = restoredPast;
          future = restoredFuture;
          loaded = savedLoaded;
        } else {
          // The instance changed while the window was closed: like any outside Patch load, one step, and nothing to redo.
          past = [...restoredPast, { before: savedCurrent, after: patch, replacesMacros: true, baselineBefore: savedLoaded, baselineAfter: patch }];
          future = [];
          loaded = patch;
        }
        if (past.length > maxHistory) past = past.slice(past.length - maxHistory);
        revision++;
        publish();
        return true;
      } catch {
        return false;
      }
    },
  };
  return store;
}
