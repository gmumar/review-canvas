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

(assignment left: (pattern_list (identifier) @flow.lhs) right: (expression_list) @flow.rhs) @flow.assign
