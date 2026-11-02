# Plan 2: Follow-ups

These come from Plan 2's task reviews and its final whole-branch review (2026-11-02). None of them blocks Plan 3. Fix them when the code nearby is touched next. Items marked **(Plan 3)** should be done before Plan 3 builds on them.

## Behaviour gaps
- **(Plan 3) Rewrites include collapsed paths.** `findRewrites` in `src/analysis/analyze.ts` still sees changes under collapsed paths (vendored or generated code). Filter its input the same way as the rest of the analysis (`isCollapsed`).
- **(Plan 3) Gaps for the agent.** Trace gaps now cover only names defined somewhere in the repo. When Plan 3 lists open gaps through MCP, check that the volume is reasonable on a real stack.
- **SSH settings.** `fetch` and `ls-remote` set a default `GIT_SSH_COMMAND` (BatchMode, ConnectTimeout) unless the user already sets one. This overrides a user's `core.sshCommand`. Fix: read `git config core.sshCommand` and add the options to it.
- **Very large stacks.** `changedLines` puts every path on the command line, which can hit the OS argument limit. Quoted paths in the diff output are not unquoted, so those items count as 1 line and are never split.
- **`grepLiterals` buffering.** It reads the whole `git grep` output before applying caps. A very common literal on a big repo can produce a large buffer.
- **Missing fetch note.** The "no PR heads found on origin" note also fires when there are no open PRs at all.
- **Celery tasks.** `@shared_task` is no longer an entry point, because the decorator match is now anchored. Add `shared_task` to the Python pattern if needed.
- **Python tuples.** `x = a, b` (a single target with a tuple value) gives no flow edges.
- **Spec parser edges.**
  - A bare `- [ ]` with no text is not a task.
  - Multi-backtick code spans are not handled.
  - `**token**` is not stripped before symbol matching.
  - Spec ids mentioned in the code itself (spec §5.3) are not matched yet.
- **Entry-point queries.** These are not detected:
  - stacked or scoped Rust attributes (`#[tokio::main]`, `#[actix_web::get]`)
  - fully qualified Java annotations
  - a reversed Python `"__main__" == __name__`
- **Value flow, Rust.** Implicit tail returns (`fn f() -> i32 { a + 1 }`) are not modelled.
- **Value flow, query coverage.** Some query coverage is missing:
  - single JS arrow parameters
  - Python `*args`
  - C pointer parameters
  - Rust `mut` patterns and `+=`
  - Java `this.x = a`
- **Steps.**
  - Sub-steps of one large symbol are not chained in `dependsOn`.
  - An empty group yields an empty step.
- **Reading path.** In `by-pr` order, nothing guards against an item appearing in two groups. Today an item can't be in two groups.

## Code quality
- `symbolTokens` and `symbolBlocks` share a duplicated definition lookup. Extract a shared `findDef`.
- `isTestSymbol` recompiles its regexes on every call.
- `mechanical.ts` has heavy inline types and `as` casts. `editSignature` is a space-joined string, so tokens containing spaces display badly.
- `commitMessages` assumes the shas are distinct.

## Test gaps
- Member-call detection with `->` and `::`.
- A store opened on an old schema with the meta-first ordering.
- `buildAreas` with custom thresholds or empty input. `areaEdges` with `references`/`imports` and `file:` endpoints.
- `addClues` caps.
- `compareFlows` trust on shared edges.
- `link.ts` branches:
  - path suffix match
  - bare tokens
  - the more-than-3 filter
  - `qualifiedName` match
  - `notInSpec` through a path link
- Test evidence: the 20-unit cap, `maxDepth` truncation, a function-symbol unit.
- `findEntries`: file-level main and dropping ambiguous names.
- `flowOrder`: a cycle with no root.
- Reading path:
  - the fallback for items no step covers
  - `tests-first` with linked items
  - first-wins for spec links
  - empty `layers`
- Tidy-ups: duplicate `vitest` imports in a few test files, an unused fixture in `steps.test.ts`, and hard-coded size boundaries in `risk.test.ts`.
