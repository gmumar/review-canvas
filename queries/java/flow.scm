; Value-flow captures (written for this project). See src/flow/local.ts.
(formal_parameter name: (identifier) @flow.param)

(variable_declarator name: (identifier) @flow.lhs value: (_) @flow.rhs) @flow.assign
(assignment_expression left: (identifier) @flow.lhs right: (_) @flow.rhs) @flow.assign

(return_statement) @flow.return

(method_invocation name: (identifier) @flow.callee arguments: (argument_list) @flow.args) @flow.call

(identifier) @flow.ref
