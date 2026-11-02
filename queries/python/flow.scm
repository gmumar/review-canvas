; Value-flow captures (written for this project). See src/flow/local.ts.
(parameters (identifier) @flow.param)
(default_parameter name: (identifier) @flow.param)
(typed_parameter (identifier) @flow.param)
(typed_default_parameter name: (identifier) @flow.param)

(assignment left: (identifier) @flow.lhs right: (_) @flow.rhs) @flow.assign
(augmented_assignment left: (identifier) @flow.lhs right: (_) @flow.rhs) @flow.assign

(return_statement) @flow.return

(call
  function: [(identifier) @flow.callee (attribute attribute: (identifier) @flow.callee)]
  arguments: (argument_list) @flow.args) @flow.call

(identifier) @flow.ref

(assignment left: (pattern_list (identifier) @flow.lhs) right: (_) @flow.rhs) @flow.assign
(assignment left: (tuple_pattern (identifier) @flow.lhs) right: (_) @flow.rhs) @flow.assign

; Function-like nodes: anything strictly inside the symbol's own function is a nested scope and is ignored.
(function_definition) @flow.scope
(lambda) @flow.scope
