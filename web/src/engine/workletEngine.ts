import { Core } from './core.ts';
import { parseInbound } from './protocol.ts';
import type { InboundMessage, MessagePortLike, OutboundMessage } from './protocol.ts';

const STATUS_RATE_HZ = 30;

/**
 * The engine side of the protocol, independent of the AudioWorklet global scope so it can run in Node tests.
 * Messages are queued as they arrive and applied together at the start of the next `process` call, so the core
 * only ever changes at a block boundary.
 */
export class WorkletEngine {
  readonly #port: MessagePortLike;
  readonly #sampleRate: number;
  #core: Core | null = null;
  readonly #queue: InboundMessage[] = [];
  #framesSinceStatus = 0;
  #peak = 0;
  #lastPeak = 0;
  #lastVoices = 0;
  #lastEffective: number[] | null = null;
  readonly #effective: number[] = [];

  /**
   * `log` receives diagnostics (the default is the console, which the AudioWorklet scope has). The start-up time
   * of the core includes generating the wavetables; docs/testing.md budgets it at 500 ms in the worklet.
   */
  constructor(
    module: WebAssembly.Module,
    sampleRate: number,
    port: MessagePortLike,
    log: (message: string) => void = (message) => console.info(`[llm-synth] ${message}`),
  ) {
    this.#port = port;
    this.#sampleRate = sampleRate;
    port.onmessage = (event) => {
      const message = parseInbound(event.data);
      if (message) this.#queue.push(message);
    };
    try {
      const started = Date.now();
      this.#core = new Core(module, sampleRate);
      log(`core init (wavetable generation included): ${Date.now() - started} ms`);
      this.#post({ type: 'ready' });
    } catch (error) {
      this.#post({ type: 'error', message: `engine failed to start: ${String(error)}` });
    }
  }

  /** Renders one block into `outputs[0]` (one or two channels). Always returns true: the node stays alive. */
  process(outputs: Float32Array[][]): boolean {
    const channels = outputs[0];
    const left = channels?.[0];
    if (!this.#core || !left) return true;
    const right = channels![1];

    this.#drain(this.#core);
    const frames = left.length;
    for (let done = 0; done < frames; ) {
      const n = Math.min(frames - done, this.#core.scratchFrames);
      this.#core.process(left.subarray(done, done + n), right?.subarray(done, done + n), n);
      done += n;
    }
    for (let i = 0; i < frames; i++) {
      const a = Math.abs(left[i]!);
      if (a > this.#peak) this.#peak = a;
    }
    this.#framesSinceStatus += frames;
    if (this.#framesSinceStatus >= this.#sampleRate / STATUS_RATE_HZ) this.#reportStatus(this.#core);
    return true;
  }

  #drain(core: Core): void {
    for (const m of this.#queue.splice(0)) {
      switch (m.type) {
        case 'loadPatch': {
          const code = core.loadPatch(m.slot, m.patch);
          if (code !== 0) this.#post({ type: 'error', message: `Patch rejected by the core (code ${code})` });
          break;
        }
        case 'setParam':
          core.setParam(m.id, m.value);
          break;
        case 'noteOn':
          core.noteOn(m.note, m.velocity);
          break;
        case 'noteOff':
          core.noteOff(m.note);
          break;
        case 'allNotesOff':
          core.allNotesOff();
          break;
      }
    }
  }

  #reportStatus(core: Core): void {
    this.#framesSinceStatus = 0;
    const peak = Math.round(this.#peak * 1000) / 1000;
    const voices = core.activeVoices;
    this.#peak = 0;
    const effective = core.effectiveParams(this.#effective);
    const last = this.#lastEffective;
    const effectiveChanged = last === null || effective.some((v, i) => v !== last[i]);
    if (peak === this.#lastPeak && voices === this.#lastVoices && !effectiveChanged) return;
    this.#lastPeak = peak;
    this.#lastVoices = voices;
    this.#lastEffective = [...effective];
    this.#post({ type: 'status', activeVoices: voices, peak, effective: [...effective] });
  }

  #post(message: OutboundMessage): void {
    this.#port.postMessage(message);
  }
}
