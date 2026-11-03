import { afterEach, expect, test, vi } from 'vitest';
import { subscribe } from '../../web/events.ts';

afterEach(() => vi.unstubAllGlobals());

const tick = () => new Promise<void>((r) => setTimeout(r, 10));

function stubFetch() {
  const calls: { signal: AbortSignal; push(text: string): void }[] = [];
  vi.stubGlobal('document', { querySelector: () => null });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
    init.signal!.addEventListener('abort', () => { try { controller.close(); } catch { /* already closed */ } });
    calls.push({ signal: init.signal!, push: (t) => controller.enqueue(new TextEncoder().encode(t)) });
    return { ok: true, status: 200, body } as unknown as Response;
  }));
  return calls;
}

test('subscribers share one connection, opened on the first and closed on the last', async () => {
  const calls = stubFetch();
  const a: string[] = [];
  const b: string[] = [];
  const offA = subscribe((e) => a.push(e.event));
  await tick();
  const offB = subscribe((e) => b.push(e.event));
  await tick();
  expect(calls).toHaveLength(1);
  calls[0]!.push('event: annotation\ndata: {"id":1}\n\n');
  await tick();
  expect(a).toEqual(['annotation']);
  expect(b).toEqual(['annotation']);
  offA();
  expect(calls[0]!.signal.aborted).toBe(false);
  calls[0]!.push('event: selection\ndata: {"nodes":[]}\n\n');
  await tick();
  expect(a).toEqual(['annotation']);
  expect(b).toEqual(['annotation', 'selection']);
  offB();
  expect(calls[0]!.signal.aborted).toBe(true);
  offB(); // a second call is harmless
  const offC = subscribe(() => {});
  await tick();
  expect(calls).toHaveLength(2);
  offC();
});
