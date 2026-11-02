; Entry points (written for this project). See src/analysis/entries.ts.
(call_expression
  function: [(identifier) @_f (selector_expression field: (field_identifier) @_f)]
  arguments: (argument_list (identifier) @entry.registered)
  (#match? @_f "^(HandleFunc|Handle|HandlerFunc)$"))
