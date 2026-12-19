// Esc closes or cancels in layers, innermost first (docs/input.md, Shortcuts): Prompt sheet or text field, armed MIDI
// learn, armed Macro. The key map overlay handles its own Esc.
export type EscapeLayer = 'sheet' | 'text' | 'learn' | 'macro';

export function escapeLayer(s: { sheet?: boolean; textField: boolean; learning: boolean; macroArmed: boolean }): EscapeLayer | null {
  if (s.sheet) return 'sheet';
  if (s.textField) return 'text';
  if (s.learning) return 'learn';
  if (s.macroArmed) return 'macro';
  return null;
}
