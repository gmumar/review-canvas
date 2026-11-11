# Agent runner: the server starts the agent, with an Agent drawer in the rail

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The reviewer never has to go to a terminal to make the agent work. The server starts the reviewer's local agent itself, as a child process. It does this only when the reviewer asks: by pressing Run in a new Agent drawer, or by asking a question.

**Why (the user's words, condensed):** "I want to use the local agent but not have this async way of having the agent come in and check for tasks." "A bubble on the agent icon on the left tool bar telling me the agent has something to say or has an answer." The drawer holds both the agent's activity and the settings. "Keep it flexible with a full command line" so it works with other agents. "Select what the agent has to do. I don't want the agent to do things without me asking": tick boxes for jobs. Pressing Ask on a question "counts as asking and should run right away."

**Architecture:**
- MCP stays the tool layer, unchanged: every agent write still goes through `session.write` and its grounding checks. What is new is that the server *starts* the agent.
- `src/agent/` holds four parts: a command template (parse and fill), the saved settings, the job list with its prompts, and `AgentRunner`. The runner spawns the command with no shell, runs one job at a time, keeps a short log, and emits an `agent` session event on every change.
- New routes under `/api/agent`. The existing SSE stream also carries `agent` events. The web app gets an Agent rail button with a bubble, and an Agent drawer.

**Tech Stack:** Node 24 `child_process.spawn`, TypeScript, React 19, vitest. No new dependencies.

**Spec:** docs/superpowers/specs/2026-10-30-visual-review-canvas-design.md (§3 step 3 and 5, §6, §8.11 questions). The user skipped a separate design doc for this plan. This plan's "Decisions" section is the design.

## Global Constraints
- These carry over unchanged: offline, the CSP, the Dusk tokens, untrusted text rendered as text (never `dangerouslySetInnerHTML`), real `<button>`s, the test commands (`npm test`, `npm run typecheck`), and a scratch `REVIEW_CANVAS_HOME` in tests.
- **No shell, ever.** The command template is split into argv by our own parser. Placeholder values are put inside single argv entries. Spawn with `shell: false`.
- **The agent runs only when asked:** on Run, on Test, or when a question is asked (`POST /api/questions`, which is also what `review-canvas ask` uses). Nothing else starts it. The server never starts it on load.
- **The command is a per-user setting, never per-repo.** It lives in `<home>/agent.json`, where `<home>` is `REVIEW_CANVAS_HOME` or `~/.cache/review-canvas`, with file mode 0600. A repo's `.review-canvas.json` must not be able to set it, because a cloned repo could then run any program.
- Every `/api/agent*` route needs the bearer token, the same as other `/api/*` routes.

## Decisions
- **Placeholders:** `{prompt}`, `{mcp_config}` (path to a ready MCP config JSON), `{mcp_url}` (`<url>/mcp`), `{token}`, `{repo}` (the repo dir). An unknown `{name}` is left as typed. If the template has no `{prompt}`, the prompt is written to the child's stdin and stdin is then closed. Otherwise stdin is `'ignore'`.
- **Default command:** `claude -p {prompt} --mcp-config {mcp_config} --strict-mcp-config --allowedTools mcp__review-canvas --setting-sources user`
- **MCP config file:** `<store dir>/mcp.json` (next to `server.json`), mode 0600, contents `{"mcpServers":{"review-canvas":{"type":"http","url":"<url>/mcp","headers":{"Authorization":"Bearer <token>"}}}}`. It is written when the runner is created and removed on `close()`.
- **Child env:** `process.env` plus `REVIEW_CANVAS_MCP_URL` and `REVIEW_CANVAS_TOKEN`. cwd is the repo dir.
- **Jobs (fixed order, label, count source in `listPending(s, Number.MAX_SAFE_INTEGER)`):**
  - `describe`: "Describe functions and files", count `descriptions`
  - `titles`: "Title steps and name groups", count `steps + groups`
  - `spec`: "Link changes to the spec", count `unlinked`
  - `gaps`: "Fill gaps in call paths", count `gaps`
  - `questions`: "Answer my questions", count `questions`
- **One run = one child process.** A Run with several ticked jobs makes one prompt: the header `Do these jobs with the review-canvas tools, in this order:`, then each job's instructions in the fixed order, then the existing `RULES` line.
- **Queue:** one run at a time. A new request while one is running is queued. A question request merges into an already queued question request (ids unioned). A job request equal to one already queued is dropped.
- **Limits:** a run is killed after 20 minutes. Stop sends SIGTERM, then SIGKILL after 5 s. The log keeps the last 200 lines; each line is cut at 2000 chars; stderr lines get the prefix `! `. Log-only state changes are emitted at most every 250 ms. Start and finish are emitted at once.
- **`wrote`:** the count of `annotation` events with `author === 'agent'` seen during the run.
- **Errors:** spawn ENOENT gives `command not found: <argv0>`. A non-zero exit gives `exited with code N`. A timeout gives `timed out after 20 minutes`. Stop gives `stopped`.
- **Bubble:** it changes only when a run finishes (`state.last.id` is new). It adds `last.wrote` to the count, and sets `warn` when `!last.ok && !last.stopped`. Opening the Agent drawer clears it, and no bubble builds up while the drawer is open. The rail shows the count (`99+` cap), or `!` when `warn` is set.
- **Ticked jobs** are remembered per browser in `localStorage['rc-agent-jobs']` (in try/catch). All are unticked by default. A job with count 0 is disabled.

## Review Focus
1. `claude` (or the typed program) is not installed: the run fails with `command not found: claude`, the bubble shows `!`, and the server keeps serving. Covered in Task 3.
2. A prompt or question text with quotes, `$(rm -rf ~)`, backticks or newlines reaches the child as one argv entry, byte for byte. Covered in Task 1 and Task 3.
3. A hung agent is killed by the timeout, Stop kills it within 5 s, and Ctrl-C on `serve` (`close()`) leaves no orphan child. Covered in Task 3.
4. Five questions asked while a run is going lead to one queued run with five ids, not five runs. Covered in Task 3.
5. An agent that prints megabytes keeps the log at 200 lines and does not flood SSE. Covered in Task 3.

---

### Task 1: Command template and saved settings

**Files:**
- Create: `src/agent/command.ts`, `src/agent/settings.ts`
- Modify: `src/store/location.ts` (export the home-dir helper `storePathFor` already computes inline)
- Test: `test/agent/command.test.ts`, `test/agent/settings.test.ts`

**Interfaces:**
- Produces:
  - `parseCommand(template: string): string[]`. It throws `Error('command is empty')` or `Error('unclosed quote')`.
  - `fillCommand(argv: string[], vars: Record<string, string>): string[]`
  - `hasPlaceholder(argv: string[], name: string): boolean`
  - `DEFAULT_COMMAND: string`
  - `reviewCanvasHome(): string` (in location.ts)
  - `interface AgentSettings { command: string }`
  - `loadAgentSettings(): Promise<AgentSettings>` returns the default when the file is missing or invalid.
  - `saveAgentSettings(s: AgentSettings): Promise<void>` validates with `parseCommand` (throws its error) and writes mode 0600.

- [ ] **Step 1: Write failing tests**
  - `parseCommand('claude -p {prompt}')` → `['claude','-p','{prompt}']`
  - `parseCommand(`a 'b c' "d \\"e\\"" f\\ g`)` → `['a','b c','d "e"','f g']`
  - `parseCommand('  ')` throws `command is empty`. `parseCommand("a 'b")` throws `unclosed quote`.
  - `fillCommand(['x','--p={prompt}','{nope}'], { prompt: 'it\'s $(rm -rf ~)\n`y`' })` → `['x', "--p=it's $(rm -rf ~)\n`y`", '{nope}']`
  - `hasPlaceholder(['a','{prompt}'], 'prompt')` is true; `hasPlaceholder(['a'], 'prompt')` is false.
  - settings: with a scratch `REVIEW_CANVAS_HOME`, a missing file gives `{ command: DEFAULT_COMMAND }`; save then load round-trips; the file mode is `0o600`; a file holding `{"command": 5}` or bad JSON loads the default; `saveAgentSettings({command: "a 'b"})` rejects with `unclosed quote` and writes nothing.
- [ ] **Step 2: Run `npx vitest run test/agent` and check that it fails**
- [ ] **Step 3: Implement.** The parser is a small state machine: whitespace separates args; `'…'` is literal; `"…"` allows `\"` and `\\`; a backslash outside quotes escapes the next char.
- [ ] **Step 4: Run `npx vitest run test/agent test/store` and check that it passes**
- [ ] **Step 5: Commit** `feat(agent): command template parser and per-user agent settings`

### Task 2: Jobs and their prompts

**Files:**
- Create: `src/agent/jobs.ts`
- Modify: `src/mcp/prompts.ts`. Move the per-job instruction text into exported constants that `jobs.ts` reuses. The three MCP prompts must produce exactly the text they do today.
- Test: `test/agent/jobs.test.ts`. Existing `test/mcp/write-tools.test.ts` prompt tests must keep passing unchanged.

**Interfaces:**
- Consumes: `listPending` (src/session/pending.ts), `RULES` and the instruction text from prompts.ts.
- Produces:
  - `type JobKind = 'describe' | 'titles' | 'spec' | 'gaps' | 'questions'`
  - `JOB_KINDS: readonly JobKind[]` (in the fixed order)
  - `interface JobInfo { kind: JobKind; label: string; count: number }`
  - `type RunRequest = { jobs: JobKind[] } | { questions: number[] } | { test: true }`
  - `listJobs(s: ReviewSession): JobInfo[]`
  - `buildPrompt(req: RunRequest): string`
  - `sameRequest(a: RunRequest, b: RunRequest): boolean`

- [ ] **Step 1: Write failing tests** (use `makeThreeLayerStack` + `openSession`, as `test/server/questions-route.test.ts` does):
  - `listJobs(s).map(j => j.kind)` equals `JOB_KINDS`, and the labels are exactly the ones in Decisions.
  - After `s.ask('file:f1.py', 'why?')` the `questions` count goes up by 1. `describe`'s count equals `listPending(s, Number.MAX_SAFE_INTEGER).descriptions.length`.
  - `buildPrompt({ jobs: ['gaps','describe'] })` starts with the header, and the describe text comes before the gaps text (fixed order, not request order). It contains `set_description` and `propose_gap_link`, and ends with `RULES`.
  - `buildPrompt({ questions: [3, 7] })` contains `3, 7` and `answer_question`, and does not contain `set_step_title`.
  - `buildPrompt({ test: true })` contains `get_stack` and contains no write tool name.
  - `sameRequest({jobs:['spec','gaps']},{jobs:['gaps','spec']})` is true; a jobs request vs a questions request is false.
- [ ] **Step 2: Run `npx vitest run test/agent/jobs.test.ts` and check that it fails**
- [ ] **Step 3: Implement.** The `titles` job text is step 3 and step 4 of `prep_stack_for_review` (steps, then groups). The `questions` text for a set of ids is: `Answer the reviewer's questions with ids <ids>. list_pending.questions gives each one's target and text. For each: get_node and get_source on its target, then answer_question with its id.` The `test` prompt is: `Call get_stack and reply with one line: the stack's head commit. Do nothing else.`
- [ ] **Step 4: Run `npx vitest run test/agent test/mcp` and check that it passes**
- [ ] **Step 5: Commit** `feat(agent): job list with counts and prompts shared with the MCP prompts`

### Task 3: AgentRunner

**Files:**
- Create: `src/agent/runner.ts`
- Test: `test/agent/runner.test.ts`. Fake agents are `process.execPath` with `-e <script>`, set through an injected `loadSettings`, so no real agent is needed.

**Interfaces:**
- Consumes: Task 1 (`parseCommand`, `fillCommand`, `hasPlaceholder`, `loadAgentSettings`), Task 2 (`RunRequest`, `buildPrompt`, `sameRequest`), `session.events`.
- Produces:
  - `interface RunRecord { id: number; request: RunRequest; startedAt: string; finishedAt: string | null; exitCode: number | null; ok: boolean | null; error: string | null; wrote: number; stopped: boolean }`
  - `interface AgentState { running: RunRecord | null; queued: RunRequest[]; last: RunRecord | null; log: string[] }`
  - `interface RunnerOptions { session: ReviewSession; repoDir: string; url: string; token: string; configDir: string; loadSettings?: () => Promise<AgentSettings>; maxRunMs?: number; killGraceMs?: number; autoAnswer?: boolean }`
  - `class AgentRunner { constructor(o: RunnerOptions); readonly mcpConfigPath: string; state(): AgentState; run(req: RunRequest): AgentState; stop(): AgentState; close(): Promise<void> }`
  - It emits `session.events.emit('agent', state())`.

- [ ] **Step 1: Write failing tests.** Use a small `waitFor(() => runner.state().last?.id === n)` helper.
  - A run of `node -e "console.log(process.argv[1])" {prompt}` with a question whose text holds `$(rm -rf ~)`, backticks and a newline: the log holds the prompt's lines unchanged, `last.ok === true`, and `exitCode === 0`.
  - With no `{prompt}` in the template, the child echoes stdin: the log holds the prompt.
  - `{mcp_config}` points at a file with mode 0600 whose JSON matches Decisions (with the token). `close()` removes it.
  - A command `definitely-not-a-program-xyz {prompt}` gives `last.ok === false` and `last.error === 'command not found: definitely-not-a-program-xyz'`.
  - `process.exit(3)` gives `error === 'exited with code 3'`.
  - A child that sleeps, with `maxRunMs: 200`, gives an `error` matching `/^timed out/`. The message is `timed out after <maxRunMs in whole minutes> minutes`, so the default gives `timed out after 20 minutes`.
  - `stop()` on a child that ignores SIGTERM (`process.on('SIGTERM',()=>{})`), with `killGraceMs: 100`: it finishes with `stopped === true` and `error === 'stopped'`.
  - `close()` while a child runs: the child pid is gone afterwards (`process.kill(pid, 0)` throws). The pid comes from the child printing `process.pid`.
  - Queue: start a slow run, then call `run({questions:[1]})` … `run({questions:[5]})` and `run({jobs:['gaps']})` twice. `state().queued` equals `[{questions:[1,2,3,4,5]}, {jobs:['gaps']}]`.
  - With `autoAnswer: true`, `session.ask(...)` starts a run whose request is `{questions:[q.id]}`.
  - A child printing 5000 lines of 5000 chars: `log.length === 200`, every line is ≤ 2000 chars, and fewer than 50 `agent` events are emitted for the run.
  - `wrote`: a child that does nothing, while the test calls `session.write(<valid description>, 'agent')` during the run, gives `wrote === 1`. A `'reviewer'` write does not count.
- [ ] **Step 2: Run `npx vitest run test/agent/runner.test.ts` and check that it fails**
- [ ] **Step 3: Implement** per Decisions. Load settings at the start of each run, so a saved command applies to the next run. Use `spawn(argv[0], rest, { cwd, env, stdio, shell: false })`. Split stdout and stderr into lines with a carry-over buffer. Kill on `close()` the same way Stop does, and wait for exit.
- [ ] **Step 4: Run `npx vitest run test/agent` and check that it passes**
- [ ] **Step 5: Commit** `feat(agent): runner that starts the local agent, one job at a time`

### Task 4: Server wiring, routes, CLI and README

**Files:**
- Create: `src/server/agent-route.ts`
- Modify:
  - `src/server/http.ts`: add a `startServer` option `makeAgent?: (info: { url: string; token: string }) => AgentRunner`. Call it after listen. Add `RouteContext.agent: AgentRunner | null`. `close()` awaits `agent.close()` first.
  - `src/server/api.ts`: `EVENTS` gets `'agent'`.
  - `src/cli/main.ts` `serve`: call `registerAgentRoutes()`, and pass `makeAgent` with `configDir = dirname(await serverInfoPath(repoDir))` and `autoAnswer: true`.
  - `README.md`: rewrite "Connect an agent". Explain the Agent drawer, the default command, the placeholders, and that the command is saved per user. Say the old `claude mcp add …` bridge still works for driving it by hand.
- Test: `test/server/agent-route.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces these routes. The web relies on the exact shapes:
  - `GET /api/agent` → `AgentDto = { command: string; defaultCommand: string; jobs: JobInfo[]; state: AgentState }`. Returns 503 `{error:'agent not available'}` when `ctx.agent` is null.
  - `POST /api/agent/command {command: string}` → `AgentDto`. Returns 400 `{error}` with the parser's message.
  - `POST /api/agent/run {jobs: JobKind[]} | {test: true}` → `AgentState`. Returns 400 when `jobs` is empty, has an unknown kind, or the body is neither shape.
  - `POST /api/agent/stop` → `AgentState`
  - SSE `event: agent`, with `data: AgentState`.

- [ ] **Step 1: Write failing tests** (server set up as in `test/server/questions-route.test.ts`, with `makeAgent` building a runner whose `loadSettings` returns a `node -e` fake):
  - Every route returns 401 without a token.
  - GET returns all five jobs and `defaultCommand === DEFAULT_COMMAND`.
  - POST command `"a 'b"` gives 400 `unclosed quote`. A valid command is returned by the next GET.
  - POST run `{jobs:[]}`, `{jobs:['nope']}` and `{}` each give 400. `{jobs:['gaps']}` gives 200 with `running` set.
  - `POST /api/questions` starts a run (auto-answer) whose request is `{questions:[id]}`.
  - `/api/events` streams an `event: agent` frame after a run starts.
  - `server.close()` with a running fake child leaves no child alive.
  - A server started without `makeAgent` gives 503 on GET `/api/agent`.
- [ ] **Step 2: Run `npx vitest run test/server/agent-route.test.ts` and check that it fails**
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run `npm test` and `npm run typecheck` and check that both pass**
- [ ] **Step 5: Commit** `feat(server): /api/agent routes; serve starts the agent on request and on new questions`

### Task 5: Agent rail button, bubble and drawer

**Files:**
- Create:
  - `web/agent/bubble.ts`
  - `web/agent/job-ticks.ts`: the localStorage read and write, plus pure `toggle`
  - `web/agent/AgentPanel.tsx`
- Modify:
  - `web/api.ts`: DTO types re-exported from src, as the file already does, plus the calls below.
  - `web/shell/Rail.tsx`: the `'agent'` item and a `badges` prop.
  - `web/shell/RailDrawer.tsx`: the title `Agent` and the body.
  - `web/app.tsx`: the bubble state, and clearing it when `rail === 'agent'`.
  - `web/styles.css`: `.rail-badge`, `.ag-*`.
- Test: `test/web/agent-bubble.test.ts`, `test/web/job-ticks.test.ts`

**Interfaces:**
- Consumes: Task 4 routes and SSE.
- Produces:
  - `getAgent(): Promise<AgentDto>`
  - `postAgentCommand(command: string): Promise<AgentDto>`
  - `postAgentRun(jobs: JobKind[]): Promise<AgentState>`
  - `postAgentTest(): Promise<AgentState>`
  - `postAgentStop(): Promise<AgentState>`
  - `interface Bubble { count: number; warn: boolean; seenRun: number | null }`
  - `noBubble`
  - `bubbleOn(b: Bubble, ev: SseEvent, drawerOpen: boolean): Bubble`
  - `clearBubble(b: Bubble): Bubble` keeps `seenRun`.
  - `badgeText(b: Bubble): string | null` returns `'!'`, `'1'`…`'99+'`, or null.
  - `RailPanel` gains `'agent'`.
  - `Rail` gets the prop `badges?: Partial<Record<RailPanel, Bubble>>`.

- [ ] **Step 1: Write failing tests**
  - `bubbleOn`: an `agent` event with `last = {id:1, ok:true, wrote:3, stopped:false}` while the drawer is closed gives `count 3`. The same event again gives no change. A new run with `id:2, wrote:2` gives `count 5`. A run with `ok:false, stopped:false` sets `warn`. `ok:false, stopped:true` does not set warn. Any event while `drawerOpen` gives `count 0, warn false`, with `seenRun` updated. A non-agent event gives the same object back.
  - `badgeText`: `{count:0,warn:false}` gives null; `count:120` gives `'99+'`; warn gives `'!'`, which wins over the count.
  - `job-ticks`: reading when localStorage throws gives `[]`. Toggling adds and removes a kind. Unknown kinds in storage are dropped.
- [ ] **Step 2: Run `npx vitest run test/web/agent-bubble.test.ts test/web/job-ticks.test.ts` and check that it fails**
- [ ] **Step 3: Implement**
  - **Rail:** the Agent button goes last in `ITEMS`. Its icon is a simple 20×20 stroke sparkle. The badge is a `<span className="rail-badge">` inside the button. The button's `aria-label` becomes `Agent, 3 new` or `Agent, last run failed`.
  - **AgentPanel layout, top to bottom:**
    1. Jobs: a checkbox list `label (count)`, then **Run**. Run is disabled when nothing ticked has count > 0, and enabled while running (the run is then queued).
    2. Status line: `Running: <labels> · N written` with **Stop**; `Queued: N` when there is a queue; `Last run: done, N written` or `Last run failed: <error>`.
    3. Log: a `<pre>` of `state.log`, shown as text and scrolled to the bottom.
    4. Command: a `<textarea>`, **Save**, **Reset to default** and **Test**. Under it, one line listing the placeholders. A save error shows under the field.
  - **Updates:** the panel loads `getAgent()` on mount. It subscribes with `subscribe()` from web/events.ts. It replaces `state` on `agent` events. It refetches `getAgent()` for job counts when a run finishes, and after `annotation` events (debounced 500 ms).
- [ ] **Step 4: Run `npm test` and `npm run typecheck` and check that both pass**
- [ ] **Step 5: Commit** `feat(web): Agent drawer with job ticks, run/stop, log and command setting; rail bubble`
