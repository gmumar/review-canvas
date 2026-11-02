; Value-flow captures (written for this project). See src/flow/local.ts.
; Complete on its own: typescript and tsx load only this file.
(required_parameter pattern: (identifier) @flow.param)
(optional_parameter pattern: (identifier) @flow.param)

(variable_declarator name: (identifier) @flow.lhs value: (_) @flow.rhs) @flow.assign
(assignment_expression left: (identifier) @flow.lhs right: (_) @flow.rhs) @flow.assign

(return_statement) @flow.return

(call_expression
  function: [(identifier) @flow.callee (member_expression property: (property_identifier) @flow.callee)]
  arguments: (arguments) @flow.args) @flow.call

(identifier) @flow.ref
(shorthand_property_identifier) @flow.ref
