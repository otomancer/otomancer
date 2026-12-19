// What the user has typed and chosen for the next Generation. The app owns it: the Generate-mode composer and the
// Perform-mode Prompt sheet show the same draft, and switching modes keeps it (docs/ui.md, Two modes).
export interface Draft {
  text: string;
  mode: 'new' | 'refine';
  /** Variations, 1-4. */
  count: number;
  /** The "describe B…" box of Perform mode's Morph picker. */
  describeB: string;
}
