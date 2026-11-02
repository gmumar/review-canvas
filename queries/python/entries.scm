; Entry points (written for this project). See src/analysis/entries.ts.
(decorated_definition
  (decorator) @_d
  definition: (function_definition name: (identifier) @entry.registered)
  ; the last name segment of the decorator must be one of these (so `@widget` and `@budget` do not match)
  (#match? @_d "^@([A-Za-z0-9_]+[.])*(route|get|post|put|delete|command|task|schedule|listener|on_[A-Za-z0-9_]*)([(]|[ ]*$)"))

(if_statement
  condition: (comparison_operator
    (identifier) @_n
    (string (string_content) @_v))
  (#eq? @_n "__name__")
  (#eq? @_v "__main__")) @entry.main
