// Request composition ([Generation contract v1, Request composition](../../../docs/generation-contract.md#request-composition)).
// A stable, cacheable prefix (the system prompt, then the few-shot pairs) and a small variable part (the Prompt and the
// Variation's direction). The schema goes into the provider's structured-output field, which the adapter translates.
// Refinement rules join the system prompt with ticket 22.
import { definition, llmJsonSchema } from '@llm-synth/schema';
import type { LlmShape } from '@llm-synth/schema';
import type { LlmRequest } from './adapter.ts';
import { TEMPORARY_FEW_SHOT, fewShotPairs } from './fewShot.ts';

export interface Direction {
  readonly id: string;
  readonly text: string;
}

/**
 * Diversity comes from the instruction, not from sampling. Variation 1 is always faithful; the others each get one
 * axis. The list belongs to `contractVersion`.
 */
export const DIRECTIONS: readonly Direction[] = [
  { id: 'faithful', text: 'Give the most literal reading of the Prompt.' },
  { id: 'timbre', text: 'Interpret the Prompt clearly differently from the literal reading along one axis: the sound source (wavetables, FM, noise, layering).' },
  { id: 'movement', text: 'Interpret the Prompt clearly differently from the literal reading along one axis: movement (envelopes, LFOs, modulation, a Pattern).' },
  { id: 'space', text: 'Interpret the Prompt clearly differently from the literal reading along one axis: space and effects (reverb, delay, chorus, drive).' },
  { id: 'register', text: 'Interpret the Prompt clearly differently from the literal reading along one axis: register and attack (octave, filter, envelope speed).' },
];

export const MAX_OUTPUT_TOKENS = 4000;
export const MAX_VARIATIONS = 4;
const SCHEMA_NAME = 'synth_patch';

export function systemPrompt(): string {
  return [
    'You are a sound designer for a wavetable synthesizer. The user describes a sound in words; you answer with one complete Patch for the synthesizer, as JSON that follows the given schema exactly. The schema describes every field with its meaning, unit and range. Stay inside the ranges.',
    '',
    'The engine at a glance:',
    '- Voices: polyphonic, mono or legato, with a level, glide and slow per-voice drift.',
    '- Two wavetable oscillators (A and B), 32 tables from basic shapes and vowels to bells, FM tones and noise bands. A can be phase-modulated by B (FM); B can also be mixed in or left silent. Each has octave, semitone and fine tuning.',
    '- A noise source, a multimode filter (low-pass through band-pass to high-pass, 12 or 24 dB) with envelope, velocity and key tracking.',
    '- An amplitude envelope and a modulation envelope (attack, decay, sustain, release), two LFOs, and six modulation slots (a source, a destination and a signed amount) for anything else that should move.',
    '- A fixed effects chain: drive, chorus, delay, reverb and a final tone tilt.',
    '- A tempo, used by the Pattern, tempo-synced LFOs and tempo-synced delay.',
    '',
    'Rules for the Macros:',
    '- There are exactly 4 Macros. Each is a performance knob that moves several parameters at once, relative to the values in `engine`.',
    "- Name each Macro from the imagery of the Prompt (an evocative word or two), not after a parameter.",
    '- Give each Macro up to 8 targets (usually 2 to 6), on `float` parameters only. A parameter appears once per Macro. `amount` is a signed percentage of the parameter\'s range; use the sign to say which way the knob turns the sound.',
    '',
    'Rules for the Pattern:',
    '- `pattern` is `null` unless the Prompt implies motion, rhythm or a drone. A sustained pad, a lead or a single bass note has no Pattern.',
    '- With a Pattern: `arp` arpeggiates the notes the player holds (or the stored chord), `sequence` plays the step sequence, `drone` holds the note set. Choose a division and tempo that fit the Prompt.',
    '',
    'Language rule: the Patch `name`, the Macro names and the explanation follow the language of the Prompt. Keys and enum values are always the schema\'s.',
    '',
    'Each message gives a Prompt and a direction. Follow the direction when choosing how to read the Prompt. Answer with the JSON only.',
  ].join('\n');
}

/** The variable part: the Prompt and the Variation's direction. */
export function userMessage(prompt: string, direction: Direction): string {
  return `Prompt: ${prompt}\nDirection: ${direction.text}`;
}

const faithful = DIRECTIONS[0]!;

/** FNV-1a, 32 bits, as 8 hex digits: a fingerprint, not a security measure. */
function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Identifies one combination of system prompt, few-shot set and direction list. It is derived from them, so it changes
 * whenever any of them changes. The leading number is the contract's own generation.
 */
export const CONTRACT_VERSION = `c1-${fingerprint(
  JSON.stringify([systemPrompt(), fewShotPairs('arrays', (p) => userMessage(p, faithful)), fewShotPairs('fixed', (p) => userMessage(p, faithful)), DIRECTIONS]),
)}`;

export interface ComposeInput {
  readonly shape: LlmShape;
  readonly model: string;
  readonly prompt: string;
  readonly direction: Direction;
  readonly effort?: LlmRequest['effort'];
  /** Schema-rejection fallback: the schema goes into the prompt instead of the provider's structured-output field. */
  readonly unconstrained?: boolean;
}

export interface ComposedRequest extends LlmRequest {
  readonly contractVersion: string;
}

/** Appended to the system prompt in the fallback. The prefix stays stable within that mode, so it still caches. */
function unconstrainedSuffix(schema: unknown): string {
  return `\n\nAnswer with one JSON object and nothing else, conforming exactly to this JSON Schema:\n${JSON.stringify(schema)}`;
}

export function composeRequest(input: ComposeInput): ComposedRequest {
  const schema = llmJsonSchema(definition, input.shape);
  const unconstrained = input.unconstrained === true;
  return {
    model: input.model,
    effort: input.effort ?? 'low',
    system: unconstrained ? systemPrompt() + unconstrainedSuffix(schema) : systemPrompt(),
    examples: fewShotPairs(input.shape, (p) => userMessage(p, faithful)),
    user: userMessage(input.prompt, input.direction),
    schema,
    schemaName: SCHEMA_NAME,
    unconstrained,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    cacheKey: `llm-synth-${CONTRACT_VERSION}-${input.shape}${unconstrained ? '-free' : ''}`,
    contractVersion: CONTRACT_VERSION,
  };
}
