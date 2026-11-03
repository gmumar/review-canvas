import { token } from './api.ts';

export interface SseEvent { event: string; data: unknown }

/** Incremental SSE parser: feed it text chunks, get back the complete events. Handles splits anywhere. */
export function parseSse(): (chunk: string) => SseEvent[] {
  let buf = '';
  return (chunk) => {
    buf += chunk.replace(/\r\n?/g, '\n');
    const out: SseEvent[] = [];
    let end: number;
    while ((end = buf.indexOf('\n\n')) !== -1) {
      const block = buf.slice(0, end);
      buf = buf.slice(end + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith(':')) continue;
        const i = line.indexOf(':');
        const field = i === -1 ? line : line.slice(0, i);
        const value = i === -1 ? '' : line.slice(i + 1).replace(/^ /, '');
        if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
      }
      if (data.length === 0) continue;
      try { out.push({ event, data: JSON.parse(data.join('\n')) }); } catch { /* ignore malformed event */ }
    }
    return out;
  };
}

const BACKOFF_MS = [1000, 2000, 5000, 10000];

interface Sub { onEvent(e: SseEvent): void; onState?(connected: boolean): void }
const subs = new Set<Sub>();
let shared: AbortController | null = null;
let connected = false;

/** One shared connection loop; stops for good when its controller aborts. */
async function run(ctl: AbortController): Promise<void> {
  const setState = (v: boolean): void => {
    if (ctl.signal.aborted) return;
    connected = v;
    for (const s of [...subs]) s.onState?.(v);
  };
  let failures = 0;
  while (!ctl.signal.aborted) {
    try {
      const res = await fetch('/api/events', { headers: { Authorization: `Bearer ${token()}` }, signal: ctl.signal });
      if (!res.ok || !res.body) throw new Error(`events: ${res.status}`);
      failures = 0;
      setState(true);
      const parse = parseSse();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const e of parse(value)) for (const s of [...subs]) s.onEvent(e);
      }
    } catch {
      if (ctl.signal.aborted) return;
    }
    setState(false);
    const wait = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)]!;
    failures++;
    await new Promise<void>((r) => { const t = setTimeout(r, wait); ctl.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
  }
}

/**
 * Subscribes to /api/events over fetch streaming (EventSource cannot send the bearer header). All subscribers share
 * one connection: it opens on the first subscriber and closes on the last. Returns unsubscribe.
 */
export function subscribe(onEvent: (e: SseEvent) => void, onState?: (connected: boolean) => void): () => void {
  const sub: Sub = onState ? { onEvent, onState } : { onEvent };
  subs.add(sub);
  if (shared === null) {
    shared = new AbortController();
    void run(shared);
  } else if (connected) {
    onState?.(true);
  }
  return () => {
    if (!subs.delete(sub) || subs.size > 0) return;
    shared?.abort();
    shared = null;
    connected = false;
  };
}
