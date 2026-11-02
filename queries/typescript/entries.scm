; Entry points (written for this project). See src/analysis/entries.ts.
(call_expression
  function: (member_expression property: (property_identifier) @_m)
  arguments: (arguments (identifier) @entry.registered)
  (#match? @_m "^(get|post|put|patch|delete|use|on|handle|command|action|schedule)$"))
