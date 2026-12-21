import type { PatchJson } from '@otomancer/schema';
import { EngineClient } from './engineClient.ts';
import type { AudioTap, EngineHost, EngineSnapshot, OutsideChange } from './engineHost.ts';
import { noPattern, processorName } from './protocol.ts';
import type { CaptureResult, EngineProcessorOptions, PatchSlot } from './protocol.ts';

/** The analyser's window: about 43 ms at 48 kHz, and 1024 spectrum bins. */
const TAP_SIZE = 2048;

export interface WebEngineHostOptions {
  /** URL of the core's `.wasm` (same origin). */
  readonly wasmUrl: string;
  /** URL of the bundled AudioWorklet module (same origin). */
  readonly workletUrl: string;
}

/** The browser pieces WebEngineHost depends on, so tests can substitute fakes. */
export interface AudioPlatform {
  /** Fetches and compiles the core. */
  loadModule(url: string): Promise<WebAssembly.Module>;
  createContext(): AudioContext;
  createNode(context: AudioContext, module: WebAssembly.Module): AudioWorkletNode;
}

export const browserAudio: AudioPlatform = {
  async loadModule(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`fetching the engine failed: HTTP ${response.status}`);
    // compile() on the bytes, not compileStreaming: it does not depend on the server's MIME type.
    return WebAssembly.compile(await response.arrayBuffer());
  },
  createContext: () => new AudioContext({ latencyHint: 'interactive' }),
  createNode(context, module) {
    const processorOptions: EngineProcessorOptions = { module };
    return new AudioWorkletNode(context, processorName, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions,
    });
  },
};

/**
 * EngineHost over an AudioWorklet. Startup follows docs/architecture.md, Engine startup:
 * the main thread fetches and compiles the `.wasm` (the worklet cannot fetch), hands the Module to the worklet
 * through `processorOptions`, and the worklet instantiates it and posts `ready`.
 * The AudioContext starts suspended and is resumed on the first user gesture.
 */
export class WebEngineHost implements EngineHost {
  readonly #options: WebEngineHostOptions;
  readonly #listeners = new Set<(snapshot: EngineSnapshot) => void>();
  #snapshot: EngineSnapshot = { status: 'idle', activeVoices: 0, peak: 0, effective: [], pattern: noPattern };
  #starting: Promise<void> | null = null;
  #context: AudioContext | null = null;
  #client: EngineClient | null = null;
  #node: AudioWorkletNode | null = null;
  #unsubscribeClient: (() => void) | null = null;
  // Commands that arrive before the worklet exists (a click while the engine loads) keep their order.
  #pending: ((client: EngineClient) => void)[] = [];

  readonly #audio: AudioPlatform;
  // Set by the first gesture; honoured as soon as the context exists, whatever the order of events.
  #wantsRunning = false;

  #analyser: AnalyserNode | null = null;
  #channelAnalysers: AnalyserNode[] = [];
  readonly output: AudioTap;

  constructor(options: WebEngineHostOptions, audio: AudioPlatform = browserAudio) {
    this.#options = options;
    this.#audio = audio;
    const host = this;
    this.output = {
      waveformLength: TAP_SIZE,
      get sampleRate() {
        return host.#analyser ? host.#context!.sampleRate : 0;
      },
      waveform(into) {
        host.#analyser?.getFloatTimeDomainData(into);
        return host.#analyser !== null;
      },
      channelWaveform(channel, into) {
        const analyser = host.#channelAnalysers[channel];
        analyser?.getFloatTimeDomainData(into);
        return analyser !== undefined;
      },
      spectrum(into) {
        host.#analyser?.getFloatFrequencyData(into);
        return host.#analyser !== null;
      },
    };
  }

  get snapshot(): EngineSnapshot {
    return this.#snapshot;
  }

  /** The web app owns its state: nothing changes from outside. */
  onOutsideChange(_listener: (change: OutsideChange) => void): () => void {
    return () => {};
  }

  subscribe(listener: (snapshot: EngineSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  start(): Promise<void> {
    this.#starting ??= this.#start();
    return this.#starting;
  }

  /**
   * Recreates the node and context and starts the core again (docs/architecture.md, Engine failure). Held notes are
   * released first, best effort: the old engine may be dead. Called from the "Restart engine" click, which is a gesture,
   * so the new context runs at once. Loading the current Patch into the new engine is the app's job, on `ready`.
   */
  async restart(): Promise<void> {
    // A start in progress is already what a restart would build; a second one would race it.
    if (this.#snapshot.status === 'loading') return this.start();
    try {
      this.#client?.allNotesOff();
    } catch {
      // the old engine is gone; its notes go with it
    }
    this.#unsubscribeClient?.();
    this.#unsubscribeClient = null;
    const node = this.#node;
    const context = this.#context;
    this.#client = null;
    this.#node = null;
    this.#analyser = null;
    this.#channelAnalysers = [];
    this.#context = null;
    this.#pending = [];
    this.#starting = null;
    this.#wantsRunning = true;
    try {
      node?.disconnect();
    } catch {
      // already disconnected
    }
    void context?.close().catch(() => {});
    this.#set({ status: 'idle', activeVoices: 0, peak: 0, effective: [], pattern: noPattern });
    return this.start();
  }

  async resume(): Promise<void> {
    this.#wantsRunning = true;
    if (this.#context) await this.#runContext(this.#context);
    // No context yet: start() creates it and honours the flag. Awaiting it keeps the gesture's promise honest.
    else await this.start();
  }

  async #runContext(context: AudioContext): Promise<void> {
    if (context.state !== 'running') await context.resume();
  }

  loadPatch(slot: PatchSlot, patch: ArrayBuffer, _source?: PatchJson): void {
    this.#send((c) => c.loadPatch(slot, patch));
  }
  setParam(id: number, value: number): void {
    this.#send((c) => c.setParam(id, value));
  }
  setMacro(index: number, value: number): void {
    this.#send((c) => c.setMacro(index, value));
  }
  noteOn(note: number, velocity: number): void {
    this.#send((c) => c.noteOn(note, velocity));
  }
  noteOff(note: number): void {
    this.#send((c) => c.noteOff(note));
  }
  allNotesOff(): void {
    this.#send((c) => c.allNotesOff());
  }
  transport(play: boolean): void {
    this.#send((c) => c.transport(play));
  }
  setLatch(on: boolean): void {
    this.#send((c) => c.setLatch(on));
  }
  setTempoOverride(bpm: number): void {
    this.#send((c) => c.setTempoOverride(bpm));
  }
  pitchBend(value: number): void {
    this.#send((c) => c.pitchBend(value));
  }
  modWheel(value: number): void {
    this.#send((c) => c.modWheel(value));
  }

  morphEngage(): void {
    this.#send((c) => c.morphEngage());
  }
  morphPosition(value: number): void {
    this.#send((c) => c.morphPosition(value));
  }
  morphLeave(): void {
    this.#send((c) => c.morphLeave());
  }
  capture(): Promise<CaptureResult> {
    if (this.#snapshot.status === 'failed') return Promise.reject(new Error(this.#snapshot.error ?? 'the engine failed'));
    return new Promise((resolve, reject) => this.#send((c) => c.capture().then(resolve, reject)));
  }

  #send(command: (client: EngineClient) => void): void {
    if (this.#client) command(this.#client);
    else if (this.#snapshot.status !== 'failed') this.#pending.push(command);
  }

  async #start(): Promise<void> {
    this.#set({ status: 'loading', activeVoices: 0, peak: 0, effective: [], pattern: noPattern });
    try {
      const module = await this.#audio.loadModule(this.#options.wasmUrl);

      const context = this.#audio.createContext();
      this.#context = context;
      // A gesture may have arrived while the engine was loading: resume right away, still inside the user activation.
      if (this.#wantsRunning) void this.#runContext(context);
      await context.audioWorklet.addModule(this.#options.workletUrl);
      const node = this.#audio.createNode(context, module);
      const client = new EngineClient(node.port);
      this.#unsubscribeClient = client.subscribe((s) => this.#set(s));
      node.onprocessorerror = () => client.fail('engine stopped \u2014 restart');
      node.connect(context.destination);
      // Side branches for the visualizations, on the main thread; nothing is heard through them. One analyser takes the
      // mono mix (scope, spectrum) and one each channel (level meter).
      const tap = () => {
        const analyser = context.createAnalyser();
        analyser.fftSize = TAP_SIZE;
        return analyser;
      };
      this.#analyser = tap();
      node.connect(this.#analyser);
      const splitter = context.createChannelSplitter(2);
      node.connect(splitter);
      this.#channelAnalysers = [0, 1].map((channel) => {
        const analyser = tap();
        splitter.connect(analyser, channel);
        return analyser;
      });
      this.#client = client;
      this.#node = node;
      if (this.#wantsRunning) await this.#runContext(context);
      for (const command of this.#pending.splice(0)) command(client);
    } catch (error) {
      this.#set({ ...this.#snapshot, status: 'failed', error: String(error) });
    }
  }

  #set(next: EngineSnapshot): void {
    this.#snapshot = next;
    for (const listener of this.#listeners) listener(next);
  }
}
