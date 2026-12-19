// Layout-aware key labels (docs/input.md, Layout labels and IME): note keys are matched by physical position, but the
// labels shown to the user come from `navigator.keyboard.getLayoutMap()` where it exists (Chromium); elsewhere they
// are the US labels.

export interface LayoutMapLike {
  get(code: string): string | undefined;
}

const US_LABELS: Readonly<Record<string, string>> = {
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Slash: '/',
  BracketLeft: '[',
  BracketRight: ']',
  Equal: '=',
  Minus: '-',
  Backquote: '`',
  Quote: "'",
  Backslash: '\\',
};

const usLabel = (code: string): string => US_LABELS[code] ?? code.replace(/^Key|^Digit/, '');

export function keyLabel(code: string, layout: LayoutMapLike | null): string {
  const label = layout?.get(code);
  return label ? label.toUpperCase() : usLabel(code);
}

/** The browser's layout map, or null where the Keyboard Map API is missing or refuses. */
export async function loadLayoutMap(nav: { keyboard?: { getLayoutMap(): Promise<LayoutMapLike> } }): Promise<LayoutMapLike | null> {
  try {
    return (await nav.keyboard?.getLayoutMap()) ?? null;
  } catch {
    return null;
  }
}
