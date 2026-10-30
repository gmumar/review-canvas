export const MAX_FILE_SIZE = 1_000_000;
const IGNORED_SEGMENTS = new Set(['node_modules', 'vendor', 'dist', 'build', '.git']);

export function skipReason(path: string, size: number, content?: Buffer): 'too-large' | 'binary' | 'ignored-path' | null {
  const segments = path.split('/');
  if (segments.some((s) => IGNORED_SEGMENTS.has(s)) || path.endsWith('.min.js')) return 'ignored-path';
  if (size > MAX_FILE_SIZE) return 'too-large';
  if (content?.includes(0)) return 'binary';
  return null;
}
