; Entry points (written for this project). See src/analysis/entries.ts.
(decorated_definition
  (decorator) @_d
  definition: (function_definition name: (identifier) @entry.registered)
  (#match? @_d "route|get|post|put|delete|command|task|schedule|on_|listener"))

(if_statement
  condition: (comparison_operator
    (identifier) @_n
    (string (string_content) @_v))
  (#eq? @_n "__name__")
  (#eq? @_v "__main__")) @entry.main
