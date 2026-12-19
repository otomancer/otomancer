// Esc closes or cancels in layers, innermost first (docs/input.md, Shortcuts): Prompt sheet or text field, armed MIDI
// learn, armed Macro. The Prompt sheet arrives with Perform mode; the key map overlay handles its own Esc.
export type EscapeLayer = 'text' | 'learn' | 'macro';

export function escapeLayer(s: { textField: boolean; learning: boolean; macroArmed: boolean }): EscapeLayer | null {
  if (s.textField) return 'text';
  if (s.learning) return 'learn';
  if (s.macroArmed) return 'macro';
  return null;
}
