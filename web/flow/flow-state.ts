/** The file path inside a symbol id (`sym:<path>#<name>:<kind>`); other ids are returned without their prefix. */
export function pathOfSymbol(id: string): string {
  const rest = id.replace(/^[a-z]+:/, '');
  const hash = rest.indexOf('#');
  return hash < 0 ? rest : rest.slice(0, hash);
}
