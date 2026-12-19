// A typed view of the compiled core: its C ABI (core/include/llm_synth.h) over a WebAssembly instance.
// Runs inside the AudioWorklet and in Node tests; no browser API is used.

interface CoreExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  llm_max_voices(): number;
  llm_init(sampleRate: number): void;
  llm_patch_buffer(slot: number): number;
  llm_patch_size(): number;
  llm_load_patch(slot: number): number;
  llm_set_param(id: number, value: number): void;
  llm_set_macro(index: number, value: number): void;
  llm_morph_engage(): number;
  llm_morph_leave(): void;
  llm_morph_position(value: number): void;
  llm_morph_position_now(value: number): void;
  llm_morph_side(): number;
  llm_capture_buffer(): number;
  llm_capture(): number;
  llm_capture_dropped(macro: number): number;
  llm_current_tempo(): number;
  llm_set_tempo_override(bpm: number): void;
  llm_set_clock(tempoBpm: number, beatPosition: number, running: number): void;
  llm_use_internal_clock(): void;
  llm_transport(play: number): void;
  llm_set_latch(on: number): void;
  llm_seed(seed: number): void;
  llm_pattern_running(): number;
  llm_transport_playing(): number;
  llm_pattern_step(): number;
  llm_param_count(): number;
  llm_effective_param(id: number): number;
  llm_note_on(note: number, velocity: number): void;
  llm_note_off(note: number): void;
  llm_all_notes_off(): void;
  llm_pitch_bend(value: number): void;
  llm_mod_wheel(value: number): void;
  llm_process(left: number, right: number, frames: number): void;
  llm_active_voices(): number;
  llm_scratch(channel: number): number;
  llm_max_block_frames(): number;
}

export class Core {
  readonly #x: CoreExports;
  readonly #left: number;
  readonly #right: number;
  readonly scratchFrames: number;
  readonly patchSize: number;
  readonly maxVoices: number;
  readonly paramCount: number;

  /** Instantiates the module (it has no imports) and initializes the core: the wavetables are generated here. */
  constructor(module: WebAssembly.Module, sampleRate: number) {
    const instance = new WebAssembly.Instance(module, {});
    const x = instance.exports as unknown as CoreExports;
    x._initialize?.(); // reactor-style modules run their static constructors here
    x.llm_init(sampleRate);
    this.#x = x;
    this.#left = x.llm_scratch(0);
    this.#right = x.llm_scratch(1);
    this.scratchFrames = x.llm_max_block_frames();
    this.patchSize = x.llm_patch_size();
    this.maxVoices = x.llm_max_voices();
    this.paramCount = x.llm_param_count();
  }

  /** Copies a binary Patch into the core's staging buffer and loads it. Returns 0, or a negative code if rejected. */
  loadPatch(slot: number, patch: ArrayBuffer): number {
    if (patch.byteLength !== this.patchSize) return -2;
    new Uint8Array(this.#x.memory.buffer, this.#x.llm_patch_buffer(slot), this.patchSize).set(new Uint8Array(patch));
    return this.#x.llm_load_patch(slot);
  }

  setParam(id: number, value: number): void {
    this.#x.llm_set_param(id, value);
  }
  /** A Macro position, 0..1: the core smooths towards it. */
  setMacro(index: number, value: number): void {
    this.#x.llm_set_macro(index, value);
  }
  /** The user's tempo (tempo lock); 0 clears it and the Patch's tempo applies. */
  setTempoOverride(bpm: number): void {
    this.#x.llm_set_tempo_override(bpm);
  }
  /** Starts a Morph from slot A towards slot B. Returns false while no Patch B was loaded. */
  morphEngage(): boolean {
    return this.#x.llm_morph_engage() === 0;
  }
  morphPosition(value: number): void {
    this.#x.llm_morph_position(value);
  }
  /** The position at once, with no smoothing (a restored state; tests that need a known history). */
  morphPositionNow(value: number): void {
    this.#x.llm_morph_position_now(value);
  }
  morphLeave(): void {
    this.#x.llm_morph_leave();
  }
  /** Freezes the blend; null while Morph is off. `dropped` is per Macro the number of targets that did not fit 8. */
  capture(): { patch: ArrayBuffer; side: 0 | 1; dropped: number[] } | null {
    if (this.#x.llm_capture() < 0) return null;
    const bytes = new Uint8Array(this.#x.memory.buffer, this.#x.llm_capture_buffer(), this.patchSize);
    return {
      patch: bytes.slice().buffer,
      side: this.#x.llm_morph_side() === 1 ? 1 : 0,
      dropped: Array.from({ length: 4 }, (_, i) => this.#x.llm_capture_dropped(i)),
    };
  }
  /** Pattern Play/Stop. */
  transport(play: boolean): void {
    this.#x.llm_transport(play ? 1 : 0);
  }
  setLatch(on: boolean): void {
    this.#x.llm_set_latch(on ? 1 : 0);
  }
  /** Seeds the Pattern's random choices (tests and the render tool). */
  seed(seed: number): void {
    this.#x.llm_seed(seed >>> 0);
  }
  /** Read-only Pattern state: the step clock or a drone runs, Play was pressed, the step that played last (-1: none). */
  get patternState(): { running: boolean; playing: boolean; step: number } {
    return { running: this.#x.llm_pattern_running() !== 0, playing: this.#x.llm_transport_playing() !== 0, step: this.#x.llm_pattern_step() };
  }
  noteOn(note: number, velocity: number): void {
    this.#x.llm_note_on(note, velocity);
  }
  noteOff(note: number): void {
    this.#x.llm_note_off(note);
  }
  allNotesOff(): void {
    this.#x.llm_all_notes_off();
  }
  /** Pitch bend, -1..+1; the range in semitones is the Patch's `voice.bendRange`. */
  pitchBend(value: number): void {
    this.#x.llm_pitch_bend(value);
  }
  /** Mod wheel, 0..1 (the `mod-wheel` modulation source). */
  modWheel(value: number): void {
    this.#x.llm_mod_wheel(value);
  }
  /** The effective (pre-modulation) value of every Engine parameter, in real units, by numeric id. */
  effectiveParams(into: number[]): number[] {
    for (let id = 0; id < this.paramCount; id++) into[id] = this.#x.llm_effective_param(id);
    return into;
  }
  get activeVoices(): number {
    return this.#x.llm_active_voices();
  }

  /** Renders up to `scratchFrames` frames and copies them into the given channels. */
  process(left: Float32Array, right: Float32Array | undefined, frames: number): void {
    const n = Math.min(frames, this.scratchFrames);
    this.#x.llm_process(this.#left, this.#right, n);
    const buffer = this.#x.memory.buffer;
    left.set(new Float32Array(buffer, this.#left, n));
    if (right) right.set(new Float32Array(buffer, this.#right, n));
  }
}
