// The hand-written AudioWorkletProcessor (not Emscripten's Wasm Audio Worklets): a thin shell over WorkletEngine.
import { processorName } from './protocol.ts';
import type { EngineProcessorOptions } from './protocol.ts';
import { WorkletEngine } from './workletEngine.ts';

// The AudioWorkletGlobalScope's globals, which the DOM typings do not describe.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(name: string, processorCtor: new (options: { processorOptions: EngineProcessorOptions }) => AudioWorkletProcessor): void;

class EngineProcessor extends AudioWorkletProcessor {
  readonly #engine: WorkletEngine;

  constructor(options: { processorOptions: EngineProcessorOptions }) {
    super();
    this.#engine = new WorkletEngine(options.processorOptions.module, sampleRate, this.port);
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    return this.#engine.process(outputs);
  }
}

registerProcessor(processorName, EngineProcessor);
