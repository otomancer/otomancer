// Server-sent events from a streamed `fetch` body: the `data:` payloads, reassembled however the bytes were split.

export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let data: string[] = [];
  const line = (l: string): string | null => {
    if (l === '') {
      if (data.length === 0) return null;
      const payload = data.join('\n');
      data = [];
      return payload;
    }
    if (l.startsWith('data:')) data.push(l.slice(5).replace(/^ /, ''));
    return null; // `event:`, `id:`, `retry:` and comments carry nothing the adapters need
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      let at: number;
      while ((at = pending.indexOf('\n')) >= 0) {
        const payload = line(pending.slice(0, at).replace(/\r$/, ''));
        pending = pending.slice(at + 1);
        if (payload !== null) yield payload;
      }
      if (done) break;
    }
    const last = line(pending.replace(/\r$/, ''));
    if (last !== null) yield last;
    const tail = line('');
    if (tail !== null) yield tail;
  } finally {
    reader.releaseLock();
  }
}
