(call_expression function: (identifier) @name) @reference.call
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (identifier) @name))) @definition.function

; #define
(preproc_def name: (identifier) @name) @definition.macro
(preproc_function_def name: (identifier) @name) @definition.macro

(union_specifier name: (type_identifier) @name body: (_)) @definition.class

; global variables (also inside #ifdef blocks)
(translation_unit
  (declaration declarator: [
    (identifier) @name
    (init_declarator declarator: [(identifier) @name (pointer_declarator declarator: (identifier) @name)])
    (array_declarator declarator: (identifier) @name)
    (pointer_declarator declarator: (identifier) @name)
  ]) @definition.constant)

(preproc_ifdef
  (declaration declarator: [
    (identifier) @name
    (init_declarator declarator: [(identifier) @name (pointer_declarator declarator: (identifier) @name)])
    (array_declarator declarator: (identifier) @name)
    (pointer_declarator declarator: (identifier) @name)
  ]) @definition.constant)
