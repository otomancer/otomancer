// The app's single source of truth for the current Patch (docs/architecture.md, State ownership and Undo / redo).
// The Patch is an immutable value; edits make new ones and tell the engine, which never owns state.
// The undo stack holds one step per gesture, as before/after Patch snapshots.
import { findParam } from '@llm-synth/schema';
import type { Definition, PatchJson } from '@llm-synth/schema';
import { patchToBlob } from '../validation/validate.ts';
import { assignOffset, removeTarget, renameMacro, setTargetAmount } from './macros.ts';
import type { MacroRefusal } from './macros.ts';
import { normalizeValue, paramValue, toEngineValue, withParam } from './params.ts';
import type { ParamValue } from './params.ts';

/** The slice of EngineHost the store uses. */
export interface PatchSink {
  setParam(id: number, value: number): void;
  setMacro(index: number, value: number): void;
  loadPatch(slot: 0, patch: ArrayBuffer): void;
}

export interface PatchState {
  readonly patch: PatchJson;
  /** The Patch differs from the one that was loaded. */
  readonly edited: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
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
  /** Makes `patch` the current Patch, as one undo step. The Patch must already have passed `validation`. */
  loadPatch(patch: PatchJson): void;
  /** A Macro position: a performance control, never an undo step and never an edit. */
  setMacroPosition(index: number, value: number): void;
  /**
   * Arm-and-move: the parameter `id` was moved to `moved`, which becomes an offset of Macro `index` while the base stays.
   * Part of the gesture in progress. Refused (and nothing changes) for a non-float parameter or a Macro with 8 targets.
   */
  assignMacroOffset(index: number, id: string, moved: unknown): 'ok' | MacroRefusal;
  /** Sets the amount (-100..+100 %) of a Macro's existing target; part of the gesture in progress. */
  setMacroTargetAmount(index: number, id: string, amount: number): void;
  /** Removes a target, as one undo step. */
  removeMacroTarget(index: number, id: string): void;
  /** Renames a Macro (cut to 24 characters; empty shows "Macro n"); part of the gesture in progress. */
  renameMacro(index: number, name: string): void;
  undo(): void;
  redo(): void;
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
  const listeners = new Set<(state: PatchState) => void>();

  const snapshot = (): PatchState => ({ patch, edited, canUndo: past.length > 0, canRedo: future.length > 0 });
  let state = snapshot();
  const publish = () => {
    edited = !samePatch(patch, loaded);
    state = snapshot();
    for (const l of listeners) l(state);
  };

  const sendWhole = () => host.loadPatch(0, patchToBlob(definition, patch));
  const push = (step: Step) => {
    past.push(step);
    if (past.length > maxHistory) past = past.slice(past.length - maxHistory);
    future = [];
  };

  /** Restores a snapshot; the live Macro positions go over it unless the step replaced them. */
  const restore = (snap: PatchJson, replacesMacros: boolean) => {
    patch = replacesMacros ? snap : { ...snap, macros: snap.macros.map((m, i) => ({ ...m, value: patch.macros[i]!.value })) };
    sendWhole();
  };

  /** Replaces the Patch with an edit of its Macros: part of the gesture; the engine learns new targets, not names. */
  const editMacros = (next: PatchJson, tellEngine: boolean) => {
    if (next === patch) return;
    gestureStart ??= patch;
    patch = next;
    if (tellEngine) sendWhole();
    publish();
  };

  const store: PatchStore = {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setParam(id, raw) {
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
    },
    loadPatch(next) {
      store.endGesture();
      const before = patch;
      push({ before, after: next, replacesMacros: true, baselineBefore: loaded, baselineAfter: next });
      patch = next;
      loaded = next;
      sendWhole();
      publish();
    },
    setMacroPosition(index, value) {
      const macro = patch.macros[index];
      if (!macro || !Number.isFinite(value)) return;
      const v = Math.min(1, Math.max(0, value));
      if (macro.value === v) return;
      patch = { ...patch, macros: patch.macros.map((m, i) => (i === index ? { ...m, value: v } : m)) };
      host.setMacro(index, v);
      publish();
    },
    assignMacroOffset(index, id, moved) {
      const result = assignOffset(patch, index, id, moved as ParamValue, paramValue(patch, id));
      if ('refused' in result) return result.refused;
      editMacros(result.patch, true);
      return 'ok';
    },
    setMacroTargetAmount(index, id, amount) {
      editMacros(setTargetAmount(patch, index, id, amount), true);
    },
    removeMacroTarget(index, id) {
      store.endGesture();
      editMacros(removeTarget(patch, index, id), true);
      store.endGesture();
    },
    renameMacro(index, name) {
      editMacros(renameMacro(patch, index, name), false);
    },
    undo() {
      store.endGesture();
      const step = past.pop();
      if (!step) return;
      future.push(step);
      loaded = step.baselineBefore;
      restore(step.before, step.replacesMacros);
      publish();
    },
    redo() {
      store.endGesture();
      const step = future.pop();
      if (!step) return;
      past.push(step);
      loaded = step.baselineAfter;
      restore(step.after, step.replacesMacros);
      publish();
    },
  };
  return store;
}
