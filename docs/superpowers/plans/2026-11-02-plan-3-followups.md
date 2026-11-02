# Plan 3: Follow-ups

These come from Plan 3's task reviews and its final whole-branch review (2026-11-02).

## Needed by Plan 4 (do in its first tasks)
- **WebSocket upgrades:**
  - Expose an upgrade hook on `startServer` that runs the same Host, Origin and token checks.
  - The Origin check is what blocks cross-site WebSocket hijacking.
- **Browser token:** decide how the page gets the token. Same-origin requests already pass the Host and Origin checks.
- **Shared helpers:**
  - Export `authorized(req, token)` and `readJson(req, maxBytes)`. `questions-route.ts` duplicates both today.
  - Turn the side-effect route import into `registerQuestionRoute()`.
- **Routing:**
  - Add prefix or fallback routes for static assets and `/api/...:id`.
  - `addRoute` only reaches servers started after the call, and built-in routes silently override routes with the same key.
- **Session events:**
  - Add `select(nodes)`, which emits `'selection'`. Nothing sets the selection today.
  - Make `review()` emit `'annotation'`.
  - Use one fan-out, or raise the listener limit.
- **Read access:**
  - Add accessors for edge labels, gap links, entry-point proposals, narration, and questions with their answers, all shown with trust `ai`.
  - Make `setStatus` skip rows that are already superseded.
- **Areas (ruling Y):** a repo under 150 files is a single `area:.`. Always split the root one level when it has subdirectories.
- **Wrong default text (ruling Z):** the `get_change_groups` description shows a literal `${GROUP_LIMIT}`, and `limitArg` says "default 200" when `list_pending` now defaults to 50.

## Other gaps
- Group and step titles cannot backtick removed symbols, because the base graph is not consulted.
- The gap-link flow is untested end to end, because no fixture has a real gap.
- Ctrl-C is held until `openSession` finishes. A second Ctrl-C still exits.
- Request bodies have no size limit. Only token-holders can reach them.
- `questions()` runs one query per question (N+1).
- Missing tests:
  - rejected annotations dropping out of views
  - `stale: true` in session views
  - populated gaps and cosmetic groups in `list_pending`
  - localhost Host/Origin positive cases
  - session GET/DELETE and 404 paths
  - an equal-length wrong token

## Rulings made during Plan 3 (each with its cost if wrong)
- P — area targets are valid when listed in GroundingContext.validTargets (session adds every `area:` id) — GroundingContext has no area list — cost: none.
- Q — models: Sonnet implementers and task reviewers, Opus final review — same as Plans 1–2 — cost: possible missed defects.
- R — subagent commits name their own model in Co-Authored-By — same as Plan 2 ruling F — cost: trailer inconsistency.
- S — gap-link supersedes per gap (latest proposal wins), not per data.to — a gap has one fill — cost: an agent's alternative fill replaces the previous one.
- T — backticked call forms like `name(args)` / `a.b(x)` are checked by their leading identifier or dotted path — brief's "strip () before testing" intent; otherwise hallucinated calls pass — cost: slightly more rejects of externa
- U — ReviewSession.write is async (Promise<Verdict & {annotation?}>) so it can read cited blobs for lineCounts before validating — validator is sync and needs line counts — cost: callers await.
- V — user asked for frugal tokens: Haiku for small-diff task reviews and all re-reviews, Sonnet for large/risky reviews and implementers, Opus final — cost: Haiku may miss subtle defects; final Opus review is the net.
- W — session.write adds implicit citations {node} for every item of a group:/step: target (narration, group-title, step-title) before validating — plan says these "cite their own items implicitly" — cost: none.
- X — #1 fixed by changing Pending.questions to {id,target,text}[] (plan defect: number[]) — cost: list_pending output shape change.
- Y — area root-split (get_overview single area for <150 files) deferred to Plan 4 Task 1 — Plan 2 algorithm, canvas needs it — cost: until then small repos show one area.
- Z — cosmetic, fix in Plan 4 Task 1 — cost: agent sees wrong default text.
