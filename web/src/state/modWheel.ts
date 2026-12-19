// The mod wheel (docs/input.md): the on-screen wheel of Perform mode and MIDI CC 1 move one value, which lives here so it
// survives a mode switch. Panic leaves it where it is.
export interface ModWheel {
  /** 0..1. */
  readonly value: number;
  subscribe(listener: (value: number) => void): () => void;
  set(value: number): void;
  /** The engine restarted: send the position again. */
  resync(): void;
}

export function createModWheel(engine: { modWheel(value: number): void }): ModWheel {
  let value = 0;
  const listeners = new Set<(v: number) => void>();
  return {
    get value() {
      return value;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      if (!Number.isFinite(next)) return;
      value = Math.min(1, Math.max(0, next));
      engine.modWheel(value);
      for (const l of listeners) l(value);
    },
    resync: () => engine.modWheel(value),
  };
}
