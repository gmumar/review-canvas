import { expect, test } from 'vitest';
import { openerFor } from '../../src/cli/opener.ts';

const url = 'http://127.0.0.1:1234/';

test('openerFor picks a fixed command per platform', () => {
  expect(openerFor('darwin', url)).toEqual({ cmd: 'open', args: [url] });
  expect(openerFor('win32', url)).toEqual({ cmd: 'explorer.exe', args: [url] });
  expect(openerFor('linux', url)).toEqual({ cmd: 'xdg-open', args: [url] });
});
