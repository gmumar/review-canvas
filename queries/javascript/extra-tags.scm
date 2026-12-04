; top-level const / let / var that are not caught as functions (the widest, then non-constant, definition wins)
(program
  (lexical_declaration
    (variable_declarator name: [(identifier) (object_pattern) (array_pattern)] @name) @definition.constant))

(program
  (variable_declaration
    (variable_declarator name: [(identifier) (object_pattern) (array_pattern)] @name) @definition.constant))

(program
  (export_statement
    declaration: [
      (lexical_declaration
        (variable_declarator name: [(identifier) (object_pattern) (array_pattern)] @name) @definition.constant)
      (variable_declaration
        (variable_declarator name: [(identifier) (object_pattern) (array_pattern)] @name) @definition.constant)
    ]))
