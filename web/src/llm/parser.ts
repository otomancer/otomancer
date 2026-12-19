// The shared incremental parser ([Generation contract v1, Streaming and progress](../../../docs/generation-contract.md#streaming-and-progress)).
// Adapters stream raw JSON text; this reads it as it arrives and counts the values of `engine` as they close, and
// names the stage once a later top-level key opens. It only drives progress. The text is parsed for real, once, when
// the stream is complete: nothing partial is ever applied.

export type Stage = 'engine' | 'macros' | 'pattern' | 'explanation';

export interface Progress {
  readonly stage: Stage;
  /** Scalar values inside the top-level `engine` that have closed so far (83 when it is complete). */
  readonly engineValues: number;
}

export interface ProgressParser {
  /** Feeds the next chunk of text and returns the progress so far. */
  push(chunk: string): Progress;
  readonly progress: Progress;
  /** Everything received. */
  readonly text: string;
  /** The longest run of consecutive whitespace characters outside a JSON string so far (the runaway signal). */
  readonly longestWhitespaceRun: number;
}

/** The stage each top-level key starts. `tempo` belongs to the Macros stage; `name` leads into the Explanation. */
const STAGE_OF_KEY: Readonly<Record<string, Stage>> = {
  engine: 'engine',
  tempo: 'macros',
  macros: 'macros',
  pattern: 'pattern',
  name: 'explanation',
  explanation: 'explanation',
};

export function createProgressParser(): ProgressParser {
  let text = '';
  let progress: Progress = { stage: 'engine', engineValues: 0 };
  // Scanner state.
  const stack: { type: 'object' | 'array'; expectKey: boolean }[] = [];
  let inString = false;
  let escaped = false;
  let stringIsKey = false;
  let key = '';
  let topKey = '';
  /** A number or literal (true, false, null) is being read; it closes at the next delimiter. */
  let bare = false;
  let whitespaceRun = 0;
  let longestWhitespaceRun = 0;

  const closeScalar = () => {
    if (topKey === 'engine') progress = { ...progress, engineValues: progress.engineValues + 1 };
  };
  const closeBare = () => {
    if (!bare) return;
    bare = false;
    closeScalar();
  };

  function scan(chunk: string) {
    for (const ch of chunk) {
      if (inString || ch === '"' || !(ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t')) whitespaceRun = 0;
      else longestWhitespaceRun = Math.max(longestWhitespaceRun, ++whitespaceRun);
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') {
          inString = false;
          if (stringIsKey) {
            if (stack.length === 1) {
              topKey = key;
              const stage = STAGE_OF_KEY[key];
              if (stage) progress = { ...progress, stage };
            }
          } else closeScalar();
        } else if (stringIsKey) key += ch;
        continue;
      }
      switch (ch) {
        case '"': {
          closeBare();
          const top = stack.at(-1);
          stringIsKey = top !== undefined && top.type === 'object' && top.expectKey;
          if (stringIsKey) {
            key = '';
            top!.expectKey = false;
          }
          inString = true;
          break;
        }
        case '{':
        case '[':
          closeBare();
          stack.push({ type: ch === '{' ? 'object' : 'array', expectKey: ch === '{' });
          break;
        case '}':
        case ']':
          closeBare();
          stack.pop();
          if (stack.length === 0) topKey = '';
          break;
        case ',': {
          closeBare();
          const top = stack.at(-1);
          if (top?.type === 'object') top.expectKey = true;
          break;
        }
        case ':':
        case ' ':
        case '\n':
        case '\r':
        case '\t':
          closeBare();
          break;
        default:
          bare = true;
      }
    }
  }

  return {
    push(chunk) {
      text += chunk;
      scan(chunk);
      return progress;
    },
    get progress() {
      return progress;
    },
    get text() {
      return text;
    },
    get longestWhitespaceRun() {
      return longestWhitespaceRun;
    },
  };
}
