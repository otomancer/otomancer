import { EngineClient } from './engineClient.ts';
import type { EngineHost, EngineSnapshot } from './engineHost.ts';
import { processorName } from './protocol.ts';
import type { EngineProcessorOptions, PatchSlot } from './protocol.ts';

export interface WebEngineHostOptions {
  /** URL of the core's `.wasm` (same origin). */
  readonly wasmUrl: string;
  /** URL of the bundled AudioWorklet module (same origin). */
  readonly workletUrl: string;
}

/**
 * EngineHost over an AudioWorklet. Startup follows docs/architecture.md, Engine startup:
 * the main thread fetches and compiles the `.wasm` (the worklet cannot fetch), hands the Module to the worklet
 * through `processorOptions`, and the worklet instantiates it and posts `ready`.
 * The AudioContext starts suspended and is resumed on the first user gesture.
 */
export class WebEngineHost implements EngineHost {
  readonly #options: WebEngineHostOptions;
  readonly #listeners = new Set<(snapshot: EngineSnapshot) => void>();
  #snapshot: EngineSnapshot = { status: 'idle', activeVoices: 0, peak: 0 };
  #starting: Promise<void> | null = null;
  #context: AudioContext | null = null;
  #client: EngineClient | null = null;
  // Commands that arrive before the worklet exists (a click while the engine loads) keep their order.
  #pending: ((client: EngineClient) => void)[] = [];

  constructor(options: WebEngineHostOptions) {
    this.#options = options;
  }

  get snapshot(): EngineSnapshot {
    return this.#snapshot;
  }

  subscribe(listener: (snapshot: EngineSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  start(): Promise<void> {
    this.#starting ??= this.#start();
    return this.#starting;
  }

  async resume(): Promise<void> {
    if (this.#context && this.#context.state !== 'running') await this.#context.resume();
  }

  loadPatch(slot: PatchSlot, patch: ArrayBuffer): void {
    this.#send((c) => c.loadPatch(slot, patch));
  }
  setParam(id: number, value: number): void {
    this.#send((c) => c.setParam(id, value));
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

  #send(command: (client: EngineClient) => void): void {
    if (this.#client) command(this.#client);
    else if (this.#snapshot.status !== 'failed') this.#pending.push(command);
  }

  async #start(): Promise<void> {
    this.#set({ ...this.#snapshot, status: 'loading' });
    try {
      const response = await fetch(this.#options.wasmUrl);
      if (!response.ok) throw new Error(`fetching the engine failed: HTTP ${response.status}`);
      // compile() on the bytes, not compileStreaming: it does not depend on the server's MIME type.
      const module = await WebAssembly.compile(await response.arrayBuffer());

      const context = new AudioContext({ latencyHint: 'interactive' });
      this.#context = context;
      await context.audioWorklet.addModule(this.#options.workletUrl);
      const processorOptions: EngineProcessorOptions = { module };
      const node = new AudioWorkletNode(context, processorName, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions,
      });
      const client = new EngineClient(node.port);
      client.subscribe((s) => this.#set(s));
      node.onprocessorerror = () => client.fail('engine stopped: restart the page');
      node.connect(context.destination);
      this.#client = client;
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
