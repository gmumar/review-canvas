(import_statement source: (string) @import.source)
(export_statement source: (string) @import.source)
(call_expression function: (identifier) @_f arguments: (arguments (string) @import.source) (#eq? @_f "require"))
