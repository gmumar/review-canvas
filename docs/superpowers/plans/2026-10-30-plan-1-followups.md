# Plan 1: Follow-ups to Start Plan 2 With

These come from Plan 1's final whole-branch review (2026-10-30). They are deferred, not dropped. Fix them at the start of Plan 2, before analysis builds on them.

## Must fix before Plan 2 builds on them
1. **Method calls are labelled `certain`.** `list.push(x)` gets a `certain`/`ast` edge to a same-file `Stack.push` (`src/index/resolve.ts`, same-file rule). Calls of the form `x.f()` must be `likely`. Detect them by checking whether the name node starts at the start of the call expression. Then bump `EXTRACTOR_VERSION`. This must be fixed before any canvas edges are drawn.
2. **Re-opening an already-indexed stack is slow.**
   - Each `indexCommit` call on a known commit parses every blob's facts and loads every edge, just to count them.
   - `loadStack` makes 1+2N of those calls plus 2N full `getSymbols` calls.
   - The estimate is 1–2 minutes at 20k files and 10 layers; the target (spec §10) is a few seconds.
   - Fix: return counts with SQL, skip commits already seen, cache facts by blob in memory, and diff only paths whose blob changed.
3. **Fork PRs and fetch.**
   - `headRefName` is not unique: forks reuse names like `patch-1`. Request `isCrossRepository` and drop cross-repo PRs.
   - A single `git fetch` of every open PR head fails entirely if any head is missing on origin. Filter to heads that exist, or fall back to fetching one branch at a time.

## Smaller items
- Edges are cached per commit, so a change to the resolution rules also needs a version bump. Rename `EXTRACTOR_VERSION` to `INDEX_VERSION`, or document this.
- Python absolute imports and Rust `crate::` imports are labelled `certain`. The plan allows that only for exact relative imports.
- Every commit stores its full set of edges and unresolved rows, with no clean-up. Consider storing per-blob edges plus per-commit cross-file edges.
- Pre-existing stores keep the old `blobs` primary key, because the schema uses `CREATE IF NOT EXISTS`. Add a schema migration with the next store change.
- The registry caches a rejected `loadLanguage` promise for the whole process. Fix this before Plan 3's long-lived server.
- With `--base origin/main`, a few code paths compare raw branch names. Most of these are now stripped of `origin/`; audit the rest.
- If the top branch is already merged into the base, the stack is returned empty with no note.
- When a class is renamed, its children appear as removed + added.
- Test gaps:
  - multi-path blobs
  - tie-breaks
  - error paths for `defaultBase`/`resolveRef`
  - the `--base` flag
  - nested transaction rollback
- Per-task minor findings, including test temp-dir leaks, the O(refs×defs) enclosing lookup, and the binary-skipped blob re-read.
