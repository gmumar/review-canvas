import { describe, expect, it } from 'vitest';
import { hopFile, hopFolder, hopsWhere, traceChoice } from '../../web/panels/trace-choice.ts';

describe('traceChoice', () => {
  it('is off while loading or with nowhere to go, jumps with one place, and offers a pick with several', () => {
    expect(traceChoice(null)).toBe('off');
    expect(traceChoice([])).toBe('off');
    expect(traceChoice([{ id: 'a', label: 'a()' }])).toBe('jump');
    expect(traceChoice([{ id: 'a', label: 'a()' }, { id: 'b', label: 'b()' }])).toBe('pick');
  });
});

describe('where a trace goes', () => {
  it('reads the file and folder from a node id', () => {
    expect(hopFile('sym:src/view/screen.ts#cardOf:function')).toBe('src/view/screen.ts');
    expect(hopFolder('sym:src/view/screen.ts#cardOf:function')).toBe('src/view');
    expect(hopFolder('file:README.md')).toBe('.');
    expect(hopFolder('dir:src')).toBeNull();
  });
  it('names the one folder, or counts several', () => {
    expect(hopsWhere([{ id: 'sym:src/a/x.ts#f:function', label: 'f' }, { id: 'sym:src/a/y.ts#g:function', label: 'g' }])).toBe('in src/a/');
    expect(hopsWhere([{ id: 'sym:src/a/x.ts#f:function', label: 'f' }, { id: 'sym:lib/y.ts#g:function', label: 'g' }])).toBe('in 2 folders');
    expect(hopsWhere([{ id: 'sym:x.ts#f:function', label: 'f' }])).toBe('in the repo root');
  });
});
