import { useCallback, useEffect, useRef, useState } from 'react';
import { getAgent, postAgentCommand, postAgentRun, postAgentStop, postAgentTest, type AgentDto, type AgentState, type JobInfo, type JobKind } from '../api.ts';
import { subscribe } from '../events.ts';
import { readTicks, toggle, writeTicks } from './job-ticks.ts';

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** What a run is doing, in words: the labels of its jobs. */
function runLabel(req: AgentState['queued'][number], jobs: JobInfo[]): string {
  if ('test' in req) return 'Test';
  if ('questions' in req) return 'Answer my questions';
  if ('describe' in req) return `Describe ${req.describe.length === 1 ? '1 node' : `${req.describe.length} nodes`}`;
  return req.jobs.map((k) => jobs.find((j) => j.kind === k)?.label ?? k).join(', ');
}

function StatusLine({ state, jobs, onStop }: { state: AgentState; jobs: JobInfo[]; onStop: () => void }) {
  const { running, last, queued } = state;
  return (
    <div className="ag-status" role="status">
      {running !== null && (
        <div className="ag-row">
          <span className="spinner" aria-hidden="true" />
          <span className="ag-text">Running: {runLabel(running.request, jobs)} · {running.wrote} written</span>
          <button type="button" className="ag-btn" onClick={onStop}>Stop</button>
        </div>
      )}
      {queued.length > 0 && <div className="ag-text">Queued: {queued.length}</div>}
      {running === null && last !== null && last.finishedAt !== null && (
        last.ok ? <div className="ag-text">Last run: done, {last.wrote} written</div>
          : <div className="ag-text ag-fail">Last run {last.stopped ? 'stopped' : 'failed'}{last.error !== null && !last.stopped ? `: ${last.error}` : ''}</div>
      )}
      {running === null && queued.length === 0 && last === null && <div className="ag-text ag-muted">Idle</div>}
    </div>
  );
}

/** The Agent drawer: pick jobs, run or stop the local agent, watch its log, and set the command that starts it. */
export function AgentPanel() {
  const [dto, setDto] = useState<AgentDto | null>(null);
  const [state, setState] = useState<AgentState | null>(null);
  const [ticks, setTicks] = useState<JobKind[]>(readTicks);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Id of the last finished run we know of; undefined until the first load. A new id means a run finished.
  const lastRunId = useRef<number | null | undefined>(undefined);
  const logRef = useRef<HTMLPreElement>(null);

  const load = useCallback((): void => {
    getAgent().then(
      (d) => { lastRunId.current ??= d.state.last?.id ?? null; setDto(d); setState(d.state); setDraft((cur) => cur ?? d.command); },
      (e: unknown) => setError(msg(e)),
    );
  }, []);
  // Job counts come from the server, so refetch them when a run ends and after annotations arrive.
  useEffect(() => {
    load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribe((e) => {
      if (e.event === 'agent') {
        const s = e.data as AgentState;
        setState(s);
        const id = s.last?.id ?? null;
        if (lastRunId.current !== undefined && lastRunId.current !== id) load();
        if (lastRunId.current !== undefined) lastRunId.current = id;
      } else if (e.event === 'annotation') {
        clearTimeout(timer);
        timer = setTimeout(load, 500);
      }
    });
    return () => { off(); clearTimeout(timer); };
  }, [load]);
  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight; }, [state?.log]);

  if (dto === null || state === null) return error !== null ? <div className="error" role="alert">{error}</div> : <div className="placeholder">Loading…</div>;

  const ticked = dto.jobs.filter((j) => j.count > 0 && ticks.includes(j.kind));
  const runnable = ticked.map((j) => j.kind);
  const items = ticked.reduce((n, j) => n + j.count, 0);
  const act = (p: Promise<AgentState>): void => { setError(null); p.then(setState, (e: unknown) => setError(msg(e))); };
  const tick = (k: JobKind): void => { const n = toggle(ticks, k); setTicks(n); writeTicks(n); };
  const setCommand = (command: string): void => {
    setSaveError(null);
    postAgentCommand(command).then((d) => { setDto(d); setDraft(d.command); }, (e: unknown) => setSaveError(msg(e)));
  };

  return (
    <div className="ag">
      <p className="ag-intro">The agent writes the titles, descriptions and answers you see here. It runs only when you press Run.</p>
      <section className="ag-sec">
        <h3 className="rd-h">Jobs</h3>
        <ul className="ag-jobs">
          {dto.jobs.map((j) => (
            <li key={j.kind}>
              <label className={j.count === 0 ? 'ag-job off' : 'ag-job'}>
                <input type="checkbox" checked={ticks.includes(j.kind) && j.count > 0} disabled={j.count === 0} onChange={() => tick(j.kind)} />
                <span>{j.label} ({j.count})</span>
              </label>
            </li>
          ))}
        </ul>
        <button type="button" className="ag-btn ag-primary" disabled={runnable.length === 0} onClick={() => act(postAgentRun(runnable))}>Run{runnable.length > 0 ? ` · ${items.toLocaleString('en-US')} items` : ''}</button>
        {error !== null && <div className="ag-err" role="alert">{error}</div>}
      </section>
      <section className="ag-sec">
        <StatusLine state={state} jobs={dto.jobs} onStop={() => act(postAgentStop())} />
        <pre className="ag-log" ref={logRef} aria-label="Agent log" tabIndex={0}>{state.log.join('\n')}</pre>
      </section>
      <section className="ag-sec">
        <details className="ag-details">
          <summary>Command</summary>
          <textarea id="ag-cmd" aria-label="Command" className="ag-cmd" rows={4} spellCheck={false} value={draft ?? ''} onChange={(e) => setDraft(e.target.value)} />
          {saveError !== null && <div className="ag-err" role="alert">{saveError}</div>}
          <div className="ag-row">
            <button type="button" className="ag-btn" onClick={() => setCommand(draft ?? '')}>Save</button>
            <button type="button" className="ag-btn" onClick={() => setCommand(dto.defaultCommand)}>Reset to default</button>
            <button type="button" className="ag-btn" onClick={() => act(postAgentTest())}>Test</button>
          </div>
          <p className="ag-hint">Placeholders: <code>{'{prompt}'}</code> <code>{'{mcp_config}'}</code> <code>{'{mcp_url}'}</code> <code>{'{token}'}</code> <code>{'{repo}'}</code></p>
        </details>
      </section>
    </div>
  );
}
