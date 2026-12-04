; `declare const x: T;` and friends
(program
  (ambient_declaration
    (lexical_declaration
      (variable_declarator name: [(identifier) (object_pattern) (array_pattern)] @name) @definition.constant)))

(program
  (ambient_declaration
    (variable_declaration
      (variable_declarator name: [(identifier) (object_pattern) (array_pattern)] @name) @definition.constant)))

; `namespace X {}`, `declare module "m" {}`, `declare global {}`
(internal_module
  name: (identifier) @name) @definition.module

(module
  name: (string) @name) @definition.module

(ambient_declaration
  (class_declaration
    name: (type_identifier) @name)) @definition.class

(ambient_declaration
  (enum_declaration
    name: (identifier) @name)) @definition.type

(public_field_definition
  name: [(property_identifier) (private_property_identifier)] @name) @definition.constant
