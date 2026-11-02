; Entry points (written for this project). See src/analysis/entries.ts.
(method_declaration
  (modifiers [(annotation name: (identifier) @_a) (marker_annotation name: (identifier) @_a)])
  name: (identifier) @entry.registered
  (#match? @_a "Mapping|Scheduled|EventListener|Command|Bean"))
