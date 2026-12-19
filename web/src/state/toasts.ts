// Transient messages ("Keys connected", "CC 16 moved from Macro 1 to Macro 4"). A list the UI renders; each goes away
// by itself after a few seconds or when dismissed.

export interface Toast {
  readonly id: number;
  readonly text: string;
}

export interface Toasts {
  readonly list: readonly Toast[];
  subscribe(listener: (list: readonly Toast[]) => void): () => void;
  show(text: string): number;
  dismiss(id: number): void;
}

export function createToasts(options: { setTimer?: (fn: () => void, ms: number) => void; ttl?: number } = {}): Toasts {
  const setTimer = options.setTimer ?? ((fn, ms) => void setTimeout(fn, ms));
  const ttl = options.ttl ?? 4000;
  let list: readonly Toast[] = [];
  let next = 1;
  const listeners = new Set<(l: readonly Toast[]) => void>();
  const publish = (l: readonly Toast[]) => {
    list = l;
    for (const f of listeners) f(list);
  };
  const toasts: Toasts = {
    get list() {
      return list;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    show(text) {
      const id = next++;
      publish([...list, { id, text }]);
      setTimer(() => toasts.dismiss(id), ttl);
      return id;
    },
    dismiss(id) {
      if (list.some((t) => t.id === id)) publish(list.filter((t) => t.id !== id));
    },
  };
  return toasts;
}
