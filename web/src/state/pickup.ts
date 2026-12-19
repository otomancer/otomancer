// Pickup (docs/input.md, Pickup): a bound CC is ignored until the controller crosses the target's current value; from
// then on it drives the target directly. Pickup is re-armed whenever the target changes by any other means (a Patch
// load, undo, the mouse): the pickup notices that by comparing the target's value with the last one it applied.

export interface Pickup {
  /** A CC value (0..1) arrived for `target`, whose current value is `current`. `apply` is the value to set, if any. */
  receive(target: number, controller: number, current: number): { readonly apply: number | null };
  /** The controller's position for `target` while it has not picked up, for the ghost marker; else null. */
  ghost(target: number, current: number): number | null;
  /** Records a controller position without driving the target (the CC that learn just bound). */
  seen(target: number, controller: number): void;
  forget(target: number): void;
}

const EPS = 1e-6;

interface Slot {
  controller: number | null;
  /** The value this pickup last applied while picked up; the target moving off it means someone else moved it. */
  applied: number | null;
}

export function createPickup(): Pickup {
  const slots = new Map<number, Slot>();
  const slot = (target: number): Slot => {
    let s = slots.get(target);
    if (!s) slots.set(target, (s = { controller: null, applied: null }));
    return s;
  };
  const pickedUp = (s: Slot, current: number) => s.applied !== null && Math.abs(current - s.applied) < EPS;

  return {
    receive(target, controller, current) {
      const s = slot(target);
      const previous = s.controller;
      s.controller = controller;
      let take = pickedUp(s, current);
      if (!take) {
        take = previous === null ? Math.abs(controller - current) < EPS : (previous - current) * (controller - current) <= 0;
      }
      if (!take) {
        s.applied = null;
        return { apply: null };
      }
      s.applied = controller;
      return { apply: controller };
    },
    ghost(target, current) {
      const s = slots.get(target);
      if (!s || s.controller === null || pickedUp(s, current)) return null;
      return s.controller;
    },
    seen(target, controller) {
      const s = slot(target);
      s.controller = controller;
      s.applied = null;
    },
    forget(target) {
      slots.delete(target);
    },
  };
}
