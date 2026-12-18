import type { MessagePortLike } from '../../src/engine/protocol.ts';

/** A MessagePort stand-in: records what was posted, and lets a test deliver data to `onmessage`. */
export class FakePort implements MessagePortLike {
  readonly sent: { message: unknown; transfer: Transferable[] }[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    this.sent.push({ message, transfer });
  }

  deliver(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }

  sentOfType(type: string): Record<string, unknown>[] {
    return this.sent.map((s) => s.message as Record<string, unknown>).filter((m) => m.type === type);
  }
}
