# Visual Review Canvas: Design

Date: 2026-10-30
Status: draft for review
Working name: **review-canvas** (placeholder; the name is not decided)

## 1. Intent

A personal, offline tool that helps one reviewer **understand** a stack of pull requests: what it does, how it fits into the codebase, and whether it moves the code toward what the spec asks for.

It is built for the hard case: a large stack of PRs in a codebase the reviewer does not know yet. The reviewer understands things top-down and visually, starting with the big picture and the spec, then zooming in, with line diffs last. Caller lists like VS Code's "find references" do not work for them, because they show *what* calls something but not *where from* or *why*.

The tool is not a product meant to compete with Anthropic Code Review, CodeRabbit and similar tools. Those tools find bugs and post comments. This one builds understanding.

### The one test

> If it does not help me understand the code and the PR, it is useless.

Every feature is judged by one question: does it help the reviewer understand faster? Anything that adds noise is cut or hidden by default. After a session, the reviewer should be able to explain what the stack does, how it moves toward the spec, and where it doesn't.

## 2. Goals, non-goals, anti-goals

**Goals**
1. Show a stack of PRs on an infinite canvas, from the architecture view all the way down to line diffs.
2. Never overwhelm. Changed code stands out; everything else is faded and collapsed.
3. Show how code connects and how data flows, including *why* a call happens.
4. Link the stack to a Markdown spec, showing coverage, gaps, and changes no spec item asks for.
5. Highlight a single flow end to end (forward or backward data flow) across the whole stack.
6. Review several stacked PRs for one feature together.
7. Let the reviewer's own local AI agent help through MCP. Everything the agent says is grounded in the AST and the code.
8. Post review comments back to the PRs. Let the reviewer leave questions for the agent.
9. Work fully offline, except for fetching PRs and posting comments.
10. Work in any language (language-agnostic).
11. Break large changes into smaller, digestible steps the reviewer can take one at a time (§8.9).

**Non-goals**
- Automatically finding bugs, or approving or blocking PRs. Risk signals exist only to direct attention.
- Hosting the tool, team or multi-user features, accounts.
- Shipping or calling any AI model. The tool never calls an AI service.
- Writing deep analysis code for individual languages at the start.
- An IDE. The tool does not edit code.

**Anti-goals** (failure even if it technically works)
- A canvas that shows "everything" and leaves the reviewer lost: a hairball.
- AI text the reviewer cannot trust, or cannot trace back to code.
- The agent doing work the tool could do itself, which makes it slow, costly or unreliable.
- Slowness on large repos that makes the reviewer give up and go back to the GitHub diff.

## 3. Constraints

- **Offline.** All analysis, UI and storage run locally. Every web asset (scripts, fonts) ships with the tool; nothing loads from a CDN. Only two operations need a network connection, and both are explicit: fetching PR metadata and branches, and posting comments.
- **The agent does as little as possible.** Anything that can be done with the AST, git or other CLI tools is done by the tool. The agent is used only for plain-language text and for judgment calls the tool cannot make (see §6).
- **Grounding.** Every piece of agent output names the code it refers to. The tool checks each reference against the AST and rejects output that refers to code which doesn't exist.
- **Language-agnostic.** Parsing is done with tree-sitter. Language servers are optional and add precision. Support for a new language comes from configuration files (query files), not new analysis code.
- **Large repos.** The canvas only draws what the current zoom level needs. Indexing is incremental.
- **Form.** A local web page. One command run in the repo starts a local server and opens `localhost` in the browser.

## 4. How it is used

1. The reviewer runs `review-canvas` in a repo checkout and points it at a stack (the top branch, or a list of PR numbers) and a spec `.md` file.
2. The tool indexes the repo, finds the stack, and opens the canvas. The map, the stack and the spec panel work immediately, without AI.
3. The reviewer can start from either side; the two stay in sync:
   - **From the agent:** "prep PR 482 for me." Through MCP, the agent fills in descriptions, "why" labels, spec links and gap links. The canvas updates live.
   - **From the tool:** items without a description show a "needs description" marker. The reviewer asks the agent to "fill in the gaps", or copies a prompt the tool has prepared.
4. The reviewer explores: follows the suggested reading path or wanders freely, traces flows, opens line diffs, pins questions for the agent, and drafts PR comments.
5. The reviewer asks the agent to "answer my review questions." Answers appear pinned next to each question.
6. The reviewer submits the draft comments to the PRs as one review per PR.

## 5. Core concepts

### 5.1 The graph

The tool builds the graph from the code. Every node and edge records **where it came from** and **how certain it is**.

- **Nodes:** repo, area (a cluster), directory, file, symbol (function, method, class, type, field, module-level value), and, for data flow only, value nodes inside a symbol (parameter, local variable, return value).
- **Edges:** contains, imports, calls, references, data flow (value to value), and spec link (spec item to node).
- **Trust levels** (each one drawn in its own style):
  - **Certain:** from the AST in a single file, or confirmed by a language server.
  - **Likely:** the tool's own rules, such as matching a name with no language server available, or a shared event, queue or table name.
  - **Suggested by AI:** proposed by the agent and checked by the tool. The reviewer can accept it (it is then saved) or reject it (it is not suggested again).
- **Stable IDs:** node IDs survive across commits where possible. Example: path + qualified symbol name + kind, with a tiebreaker. Annotations attach to an ID plus a hash of the node's content, so an annotation is marked **stale** when that code changes.

### 5.2 The stack

- **Supported stacks (decided):** plain branches, each built on the one below. This is how Graphite and hand-made stacks work. Both GitHub setups are supported:
  - each PR targets the PR below it, or
  - every PR targets `main`.

  ghstack-style stacks, which use synthetic branch names, are out of scope for now.
- **Finding the stack:**
  - **Online:** the tool reads each PR's real base branch, number and title from GitHub through `gh`, and caches them.
  - **Offline:** it uses git branch ancestry instead. Given the top branch, it walks down to `main`, and each branch on the way is one layer.
  - When both are available and they disagree, GitHub's base wins.
- Each PR's diff is computed **against the PR below it**, not against `main`.
- Stacks of up to about 10 PRs are the design target (my call). Every PR head in the stack is indexed.
- The canvas shows each PR as a coloured layer. The reviewer can view one PR, the whole stack combined, or "up to PR n".
- When a later PR rewrites code an earlier PR added, the tool highlights it as a sign the design changed partway through.

### 5.3 The spec

- The reviewer supplies one Markdown file. It may be inside the repo or not, and one spec can cover the whole stack.
- The tool splits it into **items** based on headings, numbered and bulleted lists, and checkboxes. Each item gets a stable ID (e.g. `S2.3`), based on its position in the heading structure plus a hash of its text, so links survive small edits.
- **Linking happens in two passes:**
  1. **Tool, exact matches:** spec text that mentions a path, symbol name or spec ID that also appears in the code, commit messages or the PR description.
  2. **Agent, judgment:** proposes links between items and changed nodes, with a reason. The tool checks that both ends exist.
- **The spec panel** shows each item's status for the selected PR or the whole stack: *covered*, *not touched*, or *possibly contradicted* (flagged by the agent). Changes that match no spec item get their own list, "Not in spec".

### 5.4 Flows (data flow, end to end)

- The reviewer picks any starting point: a value, parameter, field, return value, config key or function. They trace **forward** (where does this go?) or **backward** (where did this come from?). The path lights up across areas and PR layers.
- **The tool builds the path in three levels, with no AI:**
  1. **Inside a function:** where each value is set and used, using tree-sitter scope queries (`locals.scm`-style). Trust level: certain.
  2. **Across functions:** arguments bind to parameters and return values bind to the variables that receive them, following call edges. Call edges come from a language server when one is installed; otherwise from name matching, marked *likely*.
  3. **Gaps:** callbacks, dynamic dispatch, reflection, events, queues, database tables, config. The tool records each place where it loses the thread as a **gap**, along with any clues it can find without AI (matching string literals for event, queue or table names, or where a callback was registered).
- **The agent may fill gaps** with a proposed link and the evidence it is based on. The tool checks both ends exist, and draws the link as *suggested by AI*.
- **The agent may add words to the path** ("the token is refreshed here, then attached to the header"). It never decides what flows where.

### 5.5 Descriptions and "why" labels

- **Descriptions:** one line each, written by the agent, labelled as written by AI, and linked to the code. **Scope (my call):** every area (cluster), plus the files and symbols that are changed or are neighbours. Files and symbols inside faded areas are **not** described up front; they get a "needs description" marker only once the reviewer zooms into them, and `list_pending` lists only what is in scope. Each is stored with the content hash it was written for, and only rewritten when that code changes. A large repo gets described once, not on every review.
- **"Why" labels on call edges:** the tool pulls facts about the call site (the enclosing condition, handler or event registration, loop, or error path), and the agent turns them into a short phrase ("on reconnect", "drains queue"). If there is no label, the canvas shows the raw facts from the call site.

## 6. Who does what

| Job | Who | How |
|---|---|---|
| Get branches, commits, diffs, stack | Tool | `git` CLI |
| PR numbers/titles, posting comments | Tool | `gh` CLI (needs network) |
| Parse code into structure | Tool | tree-sitter |
| Calls, imports, references, types | Tool | tree-sitter queries + optional language servers |
| Symbol-aware diffs (moved vs rewritten vs format-only) | Tool | AST diff (§7.4) |
| Changed symbols and their neighbours | Tool | Map the diff onto the AST, then walk the graph |
| Data-flow trace | Tool | §5.4 levels 1–2 |
| Clusters for the zoomed-out view | Tool | Directory structure + graph clustering |
| Risk signals (size, number of callers, sensitive paths) | Tool | Simple rules the reviewer can configure |
| Split the spec into items, exact-match links | Tool | Markdown parser + string matching |
| Suggested reading order | Tool | §8.6 |
| Splitting large changes into bite-sized steps | Tool | §8.9 |
| Step titles and "after this step" lines | **Agent** | §8.9, grounded |
| Before/after flows, change groups, entry paths, tests-as-evidence, data model, history | Tool | §8.8 |
| Change group titles, extra entry points | **Agent** | §8.8, grounded |
| Claimed vs actual, checking "explain it back" | **Agent** | §8.8, grounded |
| Descriptions | **Agent** | Reads code through MCP |
| "Why" labels | **Agent**, with facts from the tool | §5.5 |
| Spec links the tool can't match exactly | **Agent** | Judgment, grounded |
| Filling flow gaps | **Agent** | Proposes a link with evidence, which the tool checks |
| Answering the reviewer's questions | **Agent** | Grounded answers |

The agent never runs git and never parses files itself. It reads everything through the tool.

## 7. Architecture

One local Node process, written in TypeScript, serves three things: the indexer and analysis, the web UI, and the MCP endpoint. Every client sees the same state.

```
            ┌──────────────── review-canvas (local Node server) ───────────────┐
 git, gh ──▶│ Git layer ─▶ Indexer (tree-sitter, opt. LSP) ─▶ Graph store       │
 spec.md ──▶│ Spec parser ─────────────────────────────────▶ (SQLite per repo) │
            │ Analysis: stack diffs, AST diff, neighbours, flows, gaps, links,  │
            │           clusters, reading path, risk signals                    │
            │ Annotation store + grounding validator                            │
            │ HTTP/WebSocket API ──▶ Browser canvas (React + React Flow)        │
            │ MCP endpoint ◀──────── reviewer's local agent                     │
            └───────────────────────────────────────────────────────────────────┘
```

### 7.1 Git layer
- Reads commits, branches and diffs with the `git` CLI. The tool fetches the stack's branches itself when the network is available, using `git fetch` and `gh pr checkout`-style refs, so the reviewer never has to fetch by hand. When offline, it works from whatever is already local.
- Detects the stack (§5.2) and computes each layer's diff against its parent.
- Optional `gh` integration: PR metadata (cached) and posting reviews.

### 7.2 Indexer
- tree-sitter parses every supported file. Standard query files (`tags.scm` for definitions and references, `locals.scm` for scopes) provide symbols, references and value flow inside a function, with no per-language code.
- Unsupported languages are still shown as files, without anything inside them.
- If a language server is installed for a language (detected on `PATH` or from config), it is used to resolve definitions and references precisely, which upgrades edges from *likely* to *certain*. Language servers are optional and run locally.
- The graph is indexed per commit, and only changed files are re-parsed. The base commit and every PR head in the stack are indexed.

### 7.3 Graph store
- One SQLite file per repo, kept in a cache directory outside the working tree.
- Stores nodes, edges, spec items, annotations, questions, draft comments and review state.

### 7.4 AST diff
- **Symbol level:** match symbols by stable ID between parent and child, and classify each as added, removed, modified, moved or renamed.
- **Format-only and comment-only changes** are detected and collapsed by default.
- **Line level:** a normal text diff inside each changed symbol, with syntax highlighting.
- Plugging in difftastic later, for richer structural line diffs, is optional.

### 7.5 Grounding validator
Every write from the agent goes through it.
- **Required:** the write names the nodes or `file:line` ranges, at a specific commit, that it is about. These are its citations.
- **Checks:**
  - every citation resolves to a real node or range at that commit
  - any identifier in backticks in the text resolves to a node within the cited area or its neighbours
  - a proposed link names a real node at both ends
- **On failure:** the write is rejected with a reason the agent can act on (e.g. "`refreshTokn` not found; did you mean `refreshToken` in auth/token.ts?") so it can try again.
- **On success:** the write is saved with who wrote it (agent), when, the commit, and the content hash.

### 7.6 MCP endpoint
- MCP over HTTP on the same local server, plus a small stdio launcher for agents that only support stdio.
- Binds to localhost only, and requires a session token.
- **Read tools (starting set):**
  - `get_stack`, `get_overview` (areas with their descriptions)
  - `get_node`, `get_source` (code for a node or range), `get_neighbors`, `search_symbols`
  - `trace_flow` (forward or backward)
  - `get_spec`, `get_selection` (what the reviewer has selected on the canvas)
  - `list_pending` (missing descriptions, open gaps, unanswered questions, unlinked changes, untitled change groups)
  - `get_change_groups`, `get_entry_paths`, `get_tests_for` (§8.8)
  - later: `get_data_model`, `get_history`, `get_pr_description`, `get_explanation` (§8.8)
- **Write tools (starting set), all validated:**
  - `set_description`, `set_edge_label`
  - `propose_spec_link`, `propose_gap_link`
  - `answer_question`, `narrate_path_step`
  - `name_change_group`, `propose_entry_point` (§8.8)
  - later: `set_claims` (claimed vs actual), `review_explanation` (explain it back)
- **MCP prompts** for the common requests: "prep stack for review", "fill in the gaps", "answer my review questions".

### 7.7 Browser canvas
React plus React Flow, with level-of-detail rendering:
- The server returns the **clustered graph for the current viewport and zoom level**, never the whole repo.
- At any zoom level, the canvas draws about 2,000 elements at most.
- If React Flow ever can't keep up, its drawing layer can be swapped out (for example, for a WebGL renderer) without changing the server.

## 8. The canvas

### 8.0 Canvas v2: drill down, one digestible screen at a time (2026-11-03, replaces the nested zoom map)
The user tried the first canvas. It opened fully expanded and unreadable: there was no hierarchy, nothing showed what to click, and the side panels took half the width. They chose a drill-down canvas in the "Dusk" look. The mockups are at claude.ai/artifact/LV2HrChFuNQVoXfdBGxVsn. This section overrides §8.1–8.3 wherever they conflict. Tones, spec links, flows, the reading path and steps keep their meaning.

- **Screens, not one map.** Each screen shows one level: root → areas (or folders grouping them) → files → one function. A breadcrumb (`repo › feature-branch › services/ › parser.py › parse_document()`) shows where you are, and any part of it is clickable. Esc and the browser's back button go up one level.
- **One digestible unit per screen.** A screen shows at most 8 changed cards. When there are more, they are grouped by the next folder level; failing that, they are paged ("+N more" card). Unchanged children fold into one "+N unchanged" chip that reveals them faded.
- **Cards speak in steps.** Each card shows its name, the agent's one-line description, its step count ("3 steps"), its PR pills, a risk flag, and "Look inside ›" when it can be opened. The card holding the first step is outlined as "start here".
- **Links between cards** are arrows labelled with call counts; AI-inferred links are dashed. A link that leaves the screen ends in a labelled stub ("→ db/ (3)") that jumps there.
- **Headline.** Every screen opens with a title and one line. The title is the agent's description of that node, or the stack title on the root screen. The line is computed: "11 changes across 4 areas, in 7 steps. Start with step 1 in api/."
- **Function screen.** The function sits centre, highlighted. It shows its +/− counts and its description. When it is large, it shows "Read it in N parts" (its §8.9 sub-steps). Callers are on the left and callees on the right, both at full strength. The other functions of the same file sit faded below.
- **Flow screen.** A traced flow (§8.5) is shown as a left-to-right chain of function cards across files, with a before/after toggle.
- **Step-through.** A "Start review · N steps" button sits in the top bar. Each step jumps to the right screen and lights that step's items; the rest fades. The top bar then shows "Step k of N", the step title, progress dots and prev/next. The screen opens with the step's "After this step:" line.
- **Panels get out of the way.** The canvas uses the full width. A slim left rail of icons (Steps, Spec, Flows) opens one slide-over drawer at a time, closed by default. Clicking a card part or a function opens a detail drawer that slides over the right side. It holds the diff, the AI explanation and "Ask the agent". It is resizable and has a full-screen button; Esc closes it.
- **Look (Dusk).** The ground is soft dark navy, never black. Cards and panels have rounded corners (16 px cards, 20 px panels, 12 px buttons) and soft shadows. The accent is lavender. Fonts are Atkinson Hyperlegible Next for text and Atkinson Hyperlegible Mono for code (chosen for readability), both bundled so the tool stays offline. Each box shows what it is with an icon and a shape: folders are round, files and file groups are page-like (a group is a small stack), functions are pills, classes and types are squarer and tinted. The exact colour values are in Plan 4b's Global Constraints.
- **Speed.** A screen holds at most about 60 elements, so layout is instant. Laid-out screens are cached per screen and layer, so going back is instant.

### 8.1 Zoom levels
1. **System map:** areas (clusters), each with a one-line description.
2. **Where the stack lands:** areas split apart to show the changed files and symbols.
3. **Flow:** symbols with calls and data-flow edges, "why" labels and trust styles.
4. **Code:** the AST-aware line diff for one symbol, opened on request.

### 8.2 Three tones (the default view)
- **Changed by the stack:** solid, coloured by PR layer.
- **Neighbours** (unchanged code that calls into, or is called by, the changes; one to two hops out, configurable): shown clearly but not coloured.
- **Everything else:** faded, and collapsed into clusters with descriptions.

The canvas opens zoomed to the part of the repo the stack touches, with the rest of the repo faded around it.

### 8.3 Keeping it calm (not overwhelming)
- Generated files, lock files and vendored code are collapsed by default. A config file lists the patterns.
- Format-only changes are collapsed.
- Edges are hidden until they are relevant: when something is selected, hovered or on a traced path, or when the zoom level is close enough.
- Risk signals appear as small markers, never as a separate list of findings.
- AI text is short by default. Clicking expands it.

### 8.4 Spec panel
A side panel with the spec items and their status (§5.3), plus the "Not in spec" list. Clicking an item highlights its linked nodes on the canvas. Clicking a node highlights its spec items.

### 8.5 Flow highlight
Select a starting point, then choose trace forward or trace backward. The path lights up across all zoom levels and PR layers, and everything else dims. Gaps show as broken links with a "needs agent" marker until they are filled.

### 8.6 Suggested reading path
A route through the stack the reviewer can follow, or ignore.
- **Built by the tool:** for each spec item in order, its linked changed symbols, grouped by change group (§8.8, behaviour groups first), ordered from where the flow begins (entry points first, following call and data-flow edges), and by PR within the stack.
- **Other orders:** "tests first" (§8.8), and "by PR".
- **At the end:** changes that aren't linked to any spec item.
- The agent can add one sentence of narration to each step.

### 8.7 Notes
- **PR comments (public):**
  - Anchor a comment to any node, edge or line.
  - The tool maps the comment onto **GitHub's own diff for that PR**, which is the diff against the PR's real base on GitHub. That is not always the stack-relative diff the canvas shows:
    - If the PR targets the PR below it, the two diffs match and every line maps directly.
    - If the PR targets `main`, GitHub's diff also includes the lower PRs' changes. Added and changed lines still map. A line the PR deleted that an earlier PR in the stack had added has no place in GitHub's diff.
  - **Fallback:** a comment whose anchor has no place in GitHub's diff becomes a general review comment. It quotes the code and gives the file and line. The same applies to anchors outside the diff altogether: an unchanged neighbour, a spec item or a whole flow.
  - Comments are saved locally as drafts, then submitted as one review per PR through `gh`.
- **Questions for the agent (private):**
  - Pin a question anywhere on the canvas. It waits in a queue that the agent reads through MCP (`list_pending`).
  - Each answer is pinned next to its question. One click turns an answer into a draft PR comment.
- **Seen markers (my call):** the reviewer can mark nodes as seen for each PR head commit. A marker is cleared if the node's content changes. This shows how much of the stack has been looked at.

### 8.8 Understanding aids
These come from code-review guides and research on what reviewers need in order to understand a change (see §13). The first version includes 1, 2, 3 and 5; the rest come next (§9). Every aid except 6 and 7 is built by the tool alone.

1. **Before / after flow (first version).**
   - Any traced flow (§8.5) can be shown on the stack's base commit and on the head, as a toggle or as an overlay.
   - Overlay styles: nodes and edges only in *before* are drawn removed (dashed), those only in *after* are drawn added, and those in both are neutral.
   - The base commit is already indexed, so this needs no new analysis.
   - Purpose: the reviewer sees what the code did before the stack, not just what it does now.
2. **Change groups (first version).**
   - The tool splits the stack's changes into groups. Changed symbols that are connected (by calls, data flow, or a type they share) form one group.
   - Each group is classified by rules: **rename / move** (from the AST diff), **tests** (test files and functions, see 5), **wiring** (changes to imports, registration or config only), or **behaviour** (everything else).
   - **Mechanical edits** (the same AST edit repeated in many places, such as a rename across 14 files) collapse into one item with a count.
   - The agent gives each group a short title. Until it does, the group shows its rule-based class.
   - Groups appear in a side panel and as outlines on the canvas. The reading path (§8.6) walks through the stack group by group, with behaviour groups first.
3. **"How do you get here" paths (first version).**
   - For any selected node, the tool shows the shortest call paths from real entry points down to it, up to a configurable number of paths.
   - Paths through faded areas collapse into the cluster box.
   - **Entry points come from rules in the per-language query/config files**: `main` functions, CLI command registration, route and handler registration, scheduled jobs, exported public API, and symbols with no callers. Test functions are excluded.
   - The agent may propose extra entry points as *suggested by AI*.
   - This replaces a flat caller list with "where callers come from".
4. **Data model panel (next).**
   - Lists the types, structs, classes, interfaces and schemas the stack touches, with fields added, removed or changed.
   - Each field links to where it is read and written.
5. **Tests as evidence (first version).**
   - **Finding tests:** by file and name patterns and test-framework calls, set in config.
   - **"Tested by" links:** from following the call graph out from each test function. These are static only, so they are marked *likely*. The tool never runs code.
   - **Gaps:** changed code that no test reaches is flagged "no test reaches this".
   - **Spec items** show the tests linked to their code.
   - The reading path offers a **"tests first"** order.
   - Importing a coverage report (e.g. lcov) to upgrade links to *certain* is a possible later addition.
6. **Claimed vs actual (next, agent).**
   - The agent splits each PR description into claims. Each claim is linked to the nodes that carry it out, or marked "not found in code".
   - Changes no claim mentions are listed separately.
   - All of it goes through the grounding validator.
7. **Explain it back (next, agent).**
   - The reviewer writes a short summary of what a PR, or the whole stack, does.
   - The agent checks it against the code and returns points marked *correct*, *wrong* or *missed*, each citing nodes.
   - This is private, and it directly tests "the one test" (§1).
8. **"Why is it like this?" (next).**
   - For any area or symbol, the tool shows recent history from `git log` and `git blame`: commits, messages, authors, dates, and PR numbers (taken from commit messages or the cached `gh` data).

### 8.9 Bite-sized steps (first version)

A large change is hard to hold in your head all at once. The tool breaks it into small steps that can be reviewed one at a time. This is a reviewer requirement.

- **What a step is:**
  - A small, connected slice of one change group (§8.8, aid 2) that fits a size budget.
  - The default budget is about 150 changed lines or 8 symbols (my call; set in config).
  - A step never mixes groups.
  - A group within budget is a single step.
- **How the tool splits a large group (no AI):**
  - It walks the group's symbols in flow order: entry points first, then along call edges, which is the same order the reading path uses (§8.6).
  - It starts a new step when the budget is reached.
  - It also starts a new step when the next symbol has no call or reference to anything already in the current step and the step is at least half full. This keeps connected code together.
- **One symbol over budget,** such as a 300-line function rewrite:
  - The symbol is split into sub-steps along its own top-level statement blocks, merged up to the budget.
  - Each sub-step shows a line range of that symbol.
- **Each step records:**
  - the earlier steps it depends on (it calls, references, or is called by a symbol in an earlier step)
  - its size
- **Not split:**
  - mechanical-edit groups, which are already one item with a count
  - cosmetic groups
- **The agent** gives each step a short title and one line saying "after this step you should understand …". Until it does, the step shows its symbol names.
- **On the canvas,** a step-through mode shows one step at a time, with everything else dimmed, and a "step 3 of 7" progress marker. The suggested reading path (§8.6) walks the steps in order. Seen markers (§8.7) count per step.

## 9. First version scope (decided)

**In the first version:**
- the three-tone map, with clusters and level-of-detail rendering
- stack layers
- the spec panel, with exact-match and agent-proposed links
- call flows with "why" labels
- data-flow tracing **inside functions** (§5.4 level 1)
- the agent filling the gaps **between functions**, as *suggested by AI* links (§5.4 level 3)
- the suggested reading path
- PR comments and questions for the agent
- the MCP endpoint
- understanding aids (§8.8):
  1. before / after flow
  2. change groups
  3. "how do you get here" paths
  5. tests as evidence
- bite-sized steps (§8.9)

**Next, after the first version:**
- understanding aids (§8.8):
  4. data model panel
  6. claimed vs actual
  7. explain it back
  8. "why is it like this?"
- precise cross-function data flow (§5.4 level 2), added one language at a time through hand-written flow query files. The first language is the one the reviewer reviews most.

The standard `tags.scm`/`locals.scm` files show definitions and uses, not how values move through assignments or which argument maps to which parameter. That is why level 2 needs a query file for each language, and why it is not in the first version.

**Out of scope for now: review rounds.**
- The tool reviews a stack at its current heads.
- It does not show "changed since my last review", and it does not move seen markers or draft comments onto new commits.
- If a stack is re-pushed, the reviewer starts a fresh review. Drafts made against the old heads are kept, but marked stale.

## 10. Performance targets (my call; adjust after a spike)
- Repos of about 20k files or 1M lines index on first run in a few minutes. After that, re-indexing a branch switch or a new commit takes seconds.
- Pan and zoom stay smooth (about 60 fps), because at most ~2,000 elements are drawn at any time.
- Opening a stack whose commits are already indexed takes a few seconds or less.

## 11. Decided vs left to the builder

**Decided by the reviewer:**
- Purpose: understanding first. The one test in §1.
- Infinite canvas: architecture down to line diffs.
- Three-tone whole-repo view, with the agent writing descriptions for faded areas.
- The agent does the least possible. The tool does everything the AST and CLI tools can do, including git.
- A two-way workflow: start from the tool or from the agent ("prep PR 482").
- The spec is a Markdown file.
- Stacked PRs for a single feature.
- Data flow, not just call graphs, in any kind of codebase.
- The agent helps fill gaps in data flow.
- Language-agnostic for as long as possible.
- A local web page.
- PR comments posted back to the PRs, plus a way to leave questions for the agent.
- First version scope as in §9: data flow inside functions, with the agent filling the gaps between functions. Precise cross-function flow comes next.
- No review rounds for now.
- Large changes are broken into smaller, digestible steps (§8.9).
- Plain-branch stacks, whether each PR targets the PR below it or targets `main`, with the comment fallback in §8.7.

**My calls (the reviewer can override):**
- TypeScript throughout; a Node server; SQLite; React + React Flow; the official MCP TypeScript SDK.
- MCP over localhost HTTP plus a stdio launcher; a session token.
- GitHub first, via `gh`; GitLab (`glab`) later.
- Three trust levels and how each is drawn.
- Spec item IDs based on position in the heading structure plus a hash of the text.
- Neighbours are one to two hops out by default.
- The rules for ordering the reading path.
- Seen markers.
- The performance targets.
- The working name `review-canvas`.
- The step budget (about 150 changed lines or 8 symbols) and the rules for splitting steps (§8.9).

**Left to the builder:**
- Exact SQLite schema and node-ID format, within §5.1.
- The clustering algorithm for areas.
- Which language servers to detect, and how.
- Visual styling, layout algorithm, and keyboard shortcuts.
- Exact MCP tool signatures, within §7.6.
- Which languages to test first. Use a spread, e.g. TypeScript, Python, Go, Java, C, Rust.

## 12. Risks
- **Accuracy of data flow without language servers.** Mitigation: trust levels, visible gaps, and the agent filling gaps with checked links.
- **Readable layouts for large graphs.** A spike should check clustering and level-of-detail rendering on a large real repo early.
- **Stable IDs across renames and moves.** Annotations may go stale more often than they should. Detecting renames in the AST diff helps.
- **Agent quality varies.** The grounding validator limits the damage, but descriptions can still be vague. Everything the agent writes is labelled and can be dismissed.

## 13. Prior art reviewed
- **CodeCanvas:** infinite canvas, PR view, MCP, but the UI is hosted.
- **Haystack:** canvas for PRs, now focused on triaging PRs written by agents.
- **Plot:** hackathon project; a canvas with intent, architecture and diff blocks.
- **code-review-graph and codebase-memory-mcp:** tree-sitter + SQLite graphs exposed over MCP; possible reference implementations or engines.
- **GitNexus:** non-commercial license.
- **Joern and CodeQL:** deep data flow for specific languages; could plug in later.
- **difftastic:** AST-based diffs.
- **Code-review guides and research behind §8.8:**
  - Google eng-practices, "Navigating a CL in review": look at the broad view first, then the main part, then the rest.
  - Bacchelli & Bird, ICSE 2013: understanding the change is reviewers' main challenge.
  - Pascarella et al., CSCW 2018: reviewers' information needs, including what the code did before.
  - Barnett et al., ICSE 2015: splitting changesets into groups → change groups.
  - Spadini et al., ICSE 2019: reviewing tests first → "tests first" order.
  - Fregnan et al., FSE 2022: file order affects review attention → the reading path.
- **Anthropic, "How the Claude Code team does code review":**
  - review findings must cite a file and line as evidence
  - severity labels
  - explainers instead of reading diffs line by line
  - reading the evidence
  - review effort scaled to risk
