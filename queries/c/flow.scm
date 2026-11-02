; Value-flow captures (written for this project). See src/flow/local.ts.
(parameter_declaration declarator: (identifier) @flow.param)

(init_declarator declarator: (identifier) @flow.lhs value: (_) @flow.rhs) @flow.assign
(assignment_expression left: (identifier) @flow.lhs right: (_) @flow.rhs) @flow.assign

(return_statement) @flow.return

(call_expression
  function: [(identifier) @flow.callee (field_expression field: (field_identifier) @flow.callee)]
  arguments: (argument_list) @flow.args) @flow.call

(identifier) @flow.ref

; Function-like nodes: anything strictly inside the symbol's own function is a nested scope and is ignored.
(function_definition) @flow.scope
