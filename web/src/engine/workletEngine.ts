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
  #lastPattern = '';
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
    log: (message: string) => void = (message) => console.info(`[otomancer] ${message}`),
    createCore: (module: WebAssembly.Module, sampleRate: number) => Core = (m, sr) => new Core(m, sr),
  ) {
    this.#port = port;
    this.#sampleRate = sampleRate;
    port.onmessage = (event) => {
      const message = parseInbound(event.data);
      if (message) this.#queue.push(message);
    };
    try {
      const started = Date.now();
      this.#core = createCore(module, sampleRate);
      log(`core init (wavetable generation included): ${Date.now() - started} ms`);
      this.#post({ type: 'ready' });
    } catch (error) {
      this.#post({ type: 'error', message: `engine failed to start: ${String(error)}` });
    }
  }

  /**
   * Renders one block into `outputs[0]` (one or two channels). Always returns true: the node stays alive.
   * A trap in the core stops the engine for good: it is reported once and every later block is silent.
   * There is no restart in here; the app recreates the node (docs/architecture.md, Engine failure).
   */
  process(outputs: Float32Array[][]): boolean {
    const channels = outputs[0];
    const left = channels?.[0];
    if (!left) return true;
    if (!this.#core) {
      left.fill(0);
      channels![1]?.fill(0);
      return true;
    }
    try {
      this.#render(this.#core, left, channels![1]);
    } catch (error) {
      this.#core = null;
      left.fill(0);
      channels![1]?.fill(0);
      this.#post({ type: 'stopped', message: `engine stopped: ${String(error)}` });
    }
    return true;
  }

  #render(core: Core, left: Float32Array, right: Float32Array | undefined): void {
    this.#drain(core);
    const frames = left.length;
    for (let done = 0; done < frames; ) {
      const n = Math.min(frames - done, core.scratchFrames);
      core.process(left.subarray(done, done + n), right?.subarray(done, done + n), n);
      done += n;
    }
    for (let i = 0; i < frames; i++) {
      const a = Math.abs(left[i]!);
      if (a > this.#peak) this.#peak = a;
    }
    this.#framesSinceStatus += frames;
    if (this.#framesSinceStatus >= this.#sampleRate / STATUS_RATE_HZ) this.#reportStatus(core);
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
        case 'macroPosition':
          core.setMacro(m.index, m.value);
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
        case 'pitchBend':
          core.pitchBend(m.value);
          break;
        case 'modWheel':
          core.modWheel(m.value);
          break;
        case 'transport':
          core.transport(m.play);
          break;
        case 'latch':
          core.setLatch(m.on);
          break;
        case 'tempoOverride':
          core.setTempoOverride(m.bpm);
          break;
        case 'morphEngage':
          core.morphEngage();
          break;
        case 'morphPosition':
          core.morphPosition(m.value);
          break;
        case 'morphLeave':
          core.morphLeave();
          break;
        case 'capture': {
          const captured = core.capture();
          if (captured) this.#post({ type: 'captured', ...captured }, [captured.patch]);
          break;
        }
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
    const pattern = core.patternState;
    const patternKey = `${pattern.running}|${pattern.playing}|${pattern.step}`;
    if (peak === this.#lastPeak && voices === this.#lastVoices && !effectiveChanged && patternKey === this.#lastPattern) return;
    this.#lastPeak = peak;
    this.#lastVoices = voices;
    this.#lastPattern = patternKey;
    this.#lastEffective = [...effective];
    this.#post({ type: 'status', activeVoices: voices, peak, effective: [...effective], pattern });
  }

  #post(message: OutboundMessage, transfer: Transferable[] = []): void {
    this.#port.postMessage(message, transfer);
  }
}
