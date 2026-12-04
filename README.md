# review-canvas

A local, offline tool for reviewing stacked PRs visually. It builds a call graph of your
stack, groups the changes, and shows them on a canvas in your browser. An AI agent can
add titles, descriptions and answers through MCP.

![review-canvas showing a branch's folders, with one file card open to list its functions and the calls between them](public/image.png)

## Install

Needs Node 24 or newer.

```sh
npm install
npm run build:web   # builds dist/web; `serve` also builds it on first use
```

Run it with `bin/review-canvas.mjs` (or `npm link` to get `review-canvas` on your PATH).

## Serve the canvas

```sh
review-canvas serve [top-branch] [--spec spec.md] [--config file] [--base main] [--no-fetch] [--no-open] [--port N] [--repo dir]
```

All arguments are optional. With none, it compares the checked-out branch with `main` (or `master`).
`top-branch` and `--base` only set the starting choice: you pick what to compare inside the app
(the chip in the top bar). The changes can be a branch, a GitHub PR (needs `gh`, and not `--no-fetch`),
or your current uncommitted changes, untracked files included. The work tree is read through a
temporary index, so your index, refs and files are never touched. Only one comparison loads at a time.

It prints `review-canvas: open http://127.0.0.1:<port>/` and opens that page in your
default browser. Use `--no-open` or `REVIEW_CANVAS_NO_OPEN=1` to skip that. Stop it with Ctrl-C.

## Using the canvas

- **Start.** The first screen, "All changes", shows the changed areas of the stack as cards, in reading order. Press **Start review** to walk the steps in reading order, or click a card.
- **Drill down.** Each card opens the next level: area, folder, file, then a function. A function screen shows its callers on the left, its callees on the right, and the diff split into parts. A screen with only one changed card is skipped: you land on the next level, and the breadcrumb still lists the skipped ones. The breadcrumb at the top goes back up. Browser back works too.
- **Step through.** With the step bar on, **Next step** and **Prev** move along the steps and show the right screen for each one. Use the left and right arrow keys as well. **Exit** turns the bar off.
- **Drawers.** The rail on the left opens the steps list, the spec and flows. **Details** or a part of a function opens a drawer with the full diff, the tests and a box to ask the agent a question.
- **Move around.** Scroll with two fingers (or the mouse wheel) to pan, pinch (or Ctrl + wheel) to zoom, or drag the background.
- **Keys.** Esc closes a drawer, then goes back a page, then goes up one level. Left and right arrows move between steps while the step bar is on. 0 or F fits the view (so does the Fit button, bottom right; + and − zoom). Keys are ignored while you type in a field.
- **Live.** New agent notes and answers show up on their own, without a reload.

## Connect an agent

Open the Agent drawer in the page. Tick the jobs you want (each shows how many items are
waiting) and press Run, or press Test to check that your agent starts. Asking a question
also runs the agent. It never runs on its own otherwise. One run is one process, and a
second request waits for the first.

The command that starts your agent is saved per user, in `agent.json` in the review-canvas
home (`REVIEW_CANVAS_HOME`, or `~/.cache/review-canvas`). A repo cannot change it. The default is:

```
claude -p {prompt} --mcp-config {mcp_config} --strict-mcp-config --allowedTools mcp__review-canvas --setting-sources user
```

The `--setting-sources user` flag keeps the reviewed repo's own Claude settings and hooks from loading.

It is split into arguments and run without a shell. These placeholders are filled in:
`{prompt}`, `{mcp_config}` (a ready MCP config file), `{mcp_url}`, `{token}` and `{repo}`.
If there is no `{prompt}`, the prompt is sent on stdin.

You can still drive it by hand. With `serve` running, add the MCP bridge to your client:

```sh
claude mcp add review-canvas -- review-canvas mcp --repo <dir>
```

`review-canvas mcp` bridges stdio to the running server. Ask the agent a question about
a symbol or file from the terminal with `review-canvas ask <target> <question...>`.

### MCP prompts

- `prep_stack_for_review`: title steps and groups, describe changes and link them to the spec.
- `fill_in_the_gaps`: handle everything `list_pending` reports.
- `answer_my_review_questions`: answer the reviewer's open questions.

## Offline guarantee

The server listens on 127.0.0.1 only. Every `/api/*` and `/mcp` call needs a bearer token
and passes Host and Origin checks. The page loads only same-origin assets: no CDN, no web
fonts, no external URLs. Git hosting is used only if `gh` is available, and `serve --no-fetch`
never touches the network.
