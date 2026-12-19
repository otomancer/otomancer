import type { EngineSnapshot } from './engineHost.ts';
import { parseOutbound, transferListOf } from './protocol.ts';
import { noPattern } from './protocol.ts';
import type { InboundMessage, MessagePortLike, PatchSlot } from './protocol.ts';

/** The main-thread end of the protocol: sends typed messages, folds the worklet's replies into a snapshot. */
export class EngineClient {
  readonly #port: MessagePortLike;
  readonly #listeners = new Set<(snapshot: EngineSnapshot) => void>();
  #snapshot: EngineSnapshot = { status: 'loading', activeVoices: 0, peak: 0, effective: [], pattern: noPattern };

  constructor(port: MessagePortLike) {
    this.#port = port;
    port.onmessage = (event) => this.#receive(event.data);
  }

  get snapshot(): EngineSnapshot {
    return this.#snapshot;
  }

  subscribe(listener: (snapshot: EngineSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Marks the engine failed from outside the protocol (a `processorerror`, a trap). */
  fail(message: string): void {
    this.#update({ ...this.#snapshot, status: 'failed', error: message });
  }

  loadPatch(slot: PatchSlot, patch: ArrayBuffer): void {
    this.#send({ type: 'loadPatch', slot, patch });
  }
  setParam(id: number, value: number): void {
    this.#send({ type: 'setParam', id, value });
  }
  setMacro(index: number, value: number): void {
    this.#send({ type: 'macroPosition', index, value });
  }
  noteOn(note: number, velocity: number): void {
    this.#send({ type: 'noteOn', note, velocity });
  }
  noteOff(note: number): void {
    this.#send({ type: 'noteOff', note });
  }
  allNotesOff(): void {
    this.#send({ type: 'allNotesOff' });
  }

  transport(play: boolean): void {
    this.#send({ type: 'transport', play });
  }
  setLatch(on: boolean): void {
    this.#send({ type: 'latch', on });
  }
  setTempoOverride(bpm: number): void {
    this.#send({ type: 'tempoOverride', bpm });
  }
  pitchBend(value: number): void {
    this.#send({ type: 'pitchBend', value });
  }
  modWheel(value: number): void {
    this.#send({ type: 'modWheel', value });
  }

  #send(message: InboundMessage): void {
    this.#port.postMessage(message, transferListOf(message));
  }

  #receive(data: unknown): void {
    const message = parseOutbound(data);
    if (!message) return;
    switch (message.type) {
      case 'ready':
        this.#update({ ...this.#snapshot, status: 'ready' });
        break;
      case 'status':
        this.#update({ ...this.#snapshot, activeVoices: message.activeVoices, peak: message.peak, effective: message.effective, pattern: message.pattern });
        break;
      case 'stopped':
        this.fail(message.message);
        break;
      case 'error':
        // An error before `ready` means the engine never started; later ones (a rejected Patch) do not stop it.
        this.#update({ ...this.#snapshot, status: this.#snapshot.status === 'ready' ? 'ready' : 'failed', error: message.message });
        break;
    }
  }

  #update(next: EngineSnapshot): void {
    this.#snapshot = next;
    for (const listener of this.#listeners) listener(next);
  }
}
