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

; Function-like nodes: anything strictly inside the symbol's own function is a nested scope and is ignored.
(arrow_function) @flow.scope
(function_expression) @flow.scope
(function_declaration) @flow.scope
(generator_function) @flow.scope
(generator_function_declaration) @flow.scope
(method_definition) @flow.scope
