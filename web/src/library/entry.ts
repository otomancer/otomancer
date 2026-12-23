// Library entries and their provenance ([Library v1, Library entry](../../../docs/library.md#library-entry)).

export type Origin = 'variation' | 'capture' | 'factory' | 'imported' | 'saved';

/**
 * The text snapshot taken when an entry is made. It never depends on another entry or record still existing; the
 * `links` are only for navigation and work while the target exists. Later tickets add the fields their origins need.
 */
export interface ParentProvenance {
  readonly name: string;
  readonly prompt?: string;
  readonly refinements?: readonly string[];
  readonly explanation?: string;
  readonly imageReading?: string;
}

export interface Provenance {
  readonly prompt?: string;
  /** The Refinement instructions up to this entry, oldest first. */
  readonly refinements?: readonly string[];
  readonly explanation?: string;
  /** What the Variation took from its Reference image: text only, the image itself is never part of an entry. */
  readonly imageReading?: string;
  readonly provider?: string;
  readonly model?: string;
  /** "edited from <name>": the label name of the source of a `saved` entry. */
  readonly editedFrom?: string;
  /** A `capture` entry: both parents (each with its Prompt if it has one) and the Morph position, as text. */
  readonly capture?: { readonly position: number; readonly parents: readonly ParentProvenance[] };
  readonly links?: { readonly generation?: string; readonly variation?: number; readonly source?: string; readonly parents?: readonly string[] };
}

/** One stored Patch. Everything but `label` is written once and never changed. */
export interface LibraryEntry {
  readonly id: string;
  readonly createdAt: number;
  readonly origin: Exclude<Origin, 'factory'>;
  /** The canonical Patch JSON, at its own `schemaVersion`. */
  readonly patch: Readonly<Record<string, unknown>>;
  readonly provenance: Provenance;
  /** The only part edited in place. */
  readonly label: { readonly name: string; readonly favourite: boolean };
}

/** What the rail lists: a stored entry or a factory Patch, with the label folded in. */
export interface RailItem {
  readonly id: string;
  readonly origin: Origin;
  readonly createdAt: number;
  readonly name: string;
  readonly favourite: boolean;
  readonly factory: boolean;
  readonly provenance: Provenance;
  readonly macroNames: readonly string[];
  /** The stored Patch, at its own `schemaVersion`. */
  readonly patch: Readonly<Record<string, unknown>>;
}
