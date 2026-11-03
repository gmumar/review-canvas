# Plan 4b (canvas v2): Follow-ups

Collected at merge on 2026-11-03. The final fix wave was cut short by a rate limit. Its work was committed (27bff01), the tests are green, and the controller checked it on the real repo. No re-review ran on that wave.

## Not verified or not done
- **Final fix wave not re-reviewed.** I1–I5 and m7, m10, m14, m16 are in the code, and a root and area screenshot look right. Never checked on screen: I4 (stepping through the parts of a large function) and I1 during step mode.
- **m6:** the flow screen may not refetch on live events (a filled gap may still say "needs agent").
- **m13:** a base-only neighbour on a removed function's screen may 404.
- **Old step titles.** Step keys changed with packing, so step titles and seen ticks from before don't match. Re-run `prep_stack_for_review`.
- **Merged steps.** A merged step is listed only under its first group's title.
- **Stubs** have no line to their source card. Stubs to the same target can look duplicated.
- **Seen ticks** still live in localStorage (ruling AP, Plan 5).
- **Unused route.** `/api/view` is no longer used by the web client.
- **Components** have no tests (ruling AC), so screens were checked only by screenshot.
- `/api/groups` measured 65–120 ms warm on the real repo (720 steps), so no cache was added.

## Rulings (Plan 4b, each with its cost if wrong)
- AS: focus screen caps of 6 callers, 6 callees and 12 siblings, each with a "+N more" count.
- AT: removed files join their longest-prefix area.
- AU: page is 0-based.
- AV: top-bar icon buttons are 36 px.
- AW: small steps pack together (same PR, area and class, within the 150-line / 8-symbol budget). Real repo: 1636 → 708 steps.
- AX: the headline and the Start button count the same steps.
- AY: loose files fold into one "N files" card.
- AZ: packing also requires the same class.
- BA: "Details" button on the focus card.
- BB: parts are numbered 1..N, with the step number as a subtitle.
- BC: cards carry `path`; a step's highlight applies only on that step's screen.
- BD: unchanged cards can be opened.
- BE: single-card levels auto-descend (supersedes paging for that case).
- BF: step numbers follow the layer view and the selected reading order.
- BG: stepping through a large function marks the current part and opens its diff.
