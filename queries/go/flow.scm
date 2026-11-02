; Value-flow captures (written for this project). See src/flow/local.ts.
(parameter_declaration name: (identifier) @flow.param)

(short_var_declaration left: (expression_list (identifier) @flow.lhs) right: (expression_list) @flow.rhs) @flow.assign
(assignment_statement left: (expression_list (identifier) @flow.lhs) right: (expression_list) @flow.rhs) @flow.assign
(var_spec name: (identifier) @flow.lhs value: (expression_list) @flow.rhs) @flow.assign

(return_statement) @flow.return

(call_expression
  function: [(identifier) @flow.callee (selector_expression field: (field_identifier) @flow.callee)]
  arguments: (argument_list) @flow.args) @flow.call

(identifier) @flow.ref
