; Value-flow captures (written for this project). See src/flow/local.ts.
(parameter pattern: (identifier) @flow.param)

(let_declaration pattern: (identifier) @flow.lhs value: (_) @flow.rhs) @flow.assign
(assignment_expression left: (identifier) @flow.lhs right: (_) @flow.rhs) @flow.assign

(return_expression) @flow.return

(call_expression
  function: [
    (identifier) @flow.callee
    (field_expression field: (field_identifier) @flow.callee)
    (scoped_identifier name: (identifier) @flow.callee)
  ]
  arguments: (arguments) @flow.args) @flow.call

(identifier) @flow.ref

; Function-like nodes: anything strictly inside the symbol's own function is a nested scope and is ignored.
(function_item) @flow.scope
(closure_expression) @flow.scope
