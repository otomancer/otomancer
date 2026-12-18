/** `steps[k].gate` -> `gate`: the key of a Pattern step field inside a step. */
export const stepFieldKey = (id: string): string => id.replace('steps[k].', '');
