// Blind listening (docs/testing.md, Blind listening): the shapes of the files and what the scores add up to.
import type { Share } from './metrics.ts';

export type Origin = 'model' | 'nearest-neighbour' | 'keyword';

/** `listen/listen.json`, all the page reads besides the audio. Nothing in it says where a sound came from. */
export interface ListenManifest {
  readonly session: string;
  readonly generations: readonly {
    readonly id: string;
    /** The Prompt, or the Refinement instruction. */
    readonly text: string;
    /** A Refinement's starting sound. */
    readonly reference?: string;
    /** Variations and the baseline output, shuffled. */
    readonly items: readonly { readonly key: string; readonly audio: string }[];
  }[];
}

/**
 * `listen-round2.json`, outside the listening folder and asked for once the ratings are locked: which of a
 * Generation's sounds are its Variations, shuffled again. Those with fewer than two are not in it.
 */
export interface Round2 {
  readonly session: string;
  readonly distinct: Readonly<Record<string, readonly string[]>>;
}

/** `listen-key.json`, which the page never reads. */
export interface ListenKey {
  readonly session: string;
  /** `id` names the render the item is a copy of. */
  readonly items: Readonly<Record<string, { readonly generation: string; readonly origin: Origin; readonly id: string }>>;
  readonly generations: Readonly<Record<string, { readonly refinement: boolean; readonly askDistinct: boolean }>>;
  readonly baseline: { readonly candidates: number; readonly required: number };
}

/** The file the page exports, kept in the run directory as `listening.json`. */
export interface Scores {
  readonly scoresFormat: 1;
  readonly session: string;
  readonly ratings: Readonly<Record<string, { readonly fit: number; readonly usable: boolean }>>;
  /** Generation id -> "clearly distinct Variations". */
  readonly distinct: Readonly<Record<string, boolean>>;
}

/** Throws, saying why, unless `value` is a scores file of this session. */
export function checkScores(value: unknown, key: ListenKey): Scores {
  const scores = value as Scores;
  if (scores?.scoresFormat !== 1 || !scores.ratings || !scores.distinct) throw new Error('this is not a scores file of the listening page');
  if (scores.session !== key.session) throw new Error('these scores are from another listening session of this run');
  for (const [item, rating] of Object.entries(scores.ratings)) {
    if (!key.items[item]) throw new Error(`the scores rate an item this session does not have: ${item}`);
    if (![1, 2, 3, 4, 5].includes(rating.fit) || typeof rating.usable !== 'boolean') throw new Error(`item ${item} needs a fit of 1-5 and usable yes or no`);
  }
  for (const [generation, answer] of Object.entries(scores.distinct)) {
    if (!key.generations[generation]?.askDistinct || typeof answer !== 'boolean') throw new Error(`no "clearly distinct" answer is asked for ${generation}`);
  }
  return scores;
}

export interface Fit {
  /** Mean over Generations of the mean fit of each one's Variations. */
  readonly model: number | null;
  /** The baseline over the same Generations; `null` when there is none. */
  readonly baseline: number | null;
  readonly generations: number;
}

const mean = (values: readonly number[]): number | null => (values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null);
const share = (answers: readonly boolean[]): Share => {
  const ok = answers.filter(Boolean).length;
  return { ok, total: answers.length, share: answers.length > 0 ? ok / answers.length : null };
};

export function summarizeListening(key: ListenKey, scores: Scores) {
  const rated = Object.entries(key.items).flatMap(([item, about]) => (scores.ratings[item] ? [{ ...about, ...scores.ratings[item] }] : []));
  const asked = Object.entries(key.generations).filter(([, g]) => g.askDistinct);
  const answered = asked.flatMap(([id]) => (scores.distinct[id] === undefined ? [] : [scores.distinct[id]!]));
  // Fewer than two Variations that succeeded are not "clearly distinct Variations": counted as no, without asking.
  const unasked = Object.values(key.generations).filter((g) => !g.askDistinct).map(() => false);

  /** Model against its baseline, Generation by Generation, so that both are judged on the same Prompts. */
  const fit = (refinement: boolean): Fit => {
    const per = Object.entries(key.generations)
      .filter(([, g]) => g.refinement === refinement)
      .map(([id]) => {
        const here = rated.filter((r) => r.generation === id);
        return { model: mean(here.filter((r) => r.origin === 'model').map((r) => r.fit)), baseline: mean(here.filter((r) => r.origin !== 'model').map((r) => r.fit)) };
      })
      .filter((g) => g.model !== null);
    const paired = per.filter((g) => g.baseline !== null);
    const over = paired.length > 0 ? paired : per;
    return { model: mean(over.map((g) => g.model!)), baseline: mean(paired.map((g) => g.baseline!)), generations: over.length };
  };

  return {
    rated: rated.length,
    items: Object.keys(key.items).length,
    /** Every item scored: only then are the bars judged. */
    complete: rated.length === Object.keys(key.items).length,
    usable: share(rated.filter((r) => r.origin === 'model').map((r) => r.usable)),
    fit: fit(false),
    refinementFit: fit(true),
    distinct: share([...answered, ...unasked]),
    distinctAsked: asked.length,
    distinctAnswered: answered.length,
    baseline: key.baseline,
  };
}

export type Listening = ReturnType<typeof summarizeListening>;
