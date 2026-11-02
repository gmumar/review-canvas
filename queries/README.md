# Vendored queries

`*/tags.scm` files are copied unmodified from the upstream tree-sitter grammar
packages by `scripts/vendor-queries.sh` (pinned versions listed there).
They are MIT licensed, Copyright (c) the respective tree-sitter grammar authors
(tree-sitter-python, -javascript, -typescript, -go, -rust, -java, -c).

`extra-tags.scm`, `imports.scm` and `flow.scm` are written for this project.
The typescript and tsx languages combine `typescript/tags.scm` with `javascript/tags.scm`.
`flow.scm` captures params, assignments, returns, calls and identifier uses for `src/flow/local.ts`.
Capture names: `@flow.param`, `@flow.assign` (with `@flow.lhs`, `@flow.rhs`), `@flow.return`, `@flow.call` (with `@flow.callee`, `@flow.args`), `@flow.ref`.
Like `imports.scm`, only the first `flow.scm` found in a language's query directories is used.
