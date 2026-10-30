# Vendored queries

`*/tags.scm` files are copied unmodified from the upstream tree-sitter grammar
packages by `scripts/vendor-queries.sh` (pinned versions listed there).
They are MIT licensed, Copyright (c) the respective tree-sitter grammar authors
(tree-sitter-python, -javascript, -typescript, -go, -rust, -java, -c).

`extra-tags.scm` and `imports.scm` are written for this project.
The typescript and tsx languages combine `typescript/tags.scm` with `javascript/tags.scm`.
