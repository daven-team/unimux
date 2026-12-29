import { expect, it } from 'vitest';
import { parseInline } from '../src/shared/changelog';

it('finds bold words and code in a line and never makes HTML of the rest', () => {
  expect(parseInline('**Status bar** with `v0.5.5`, <b>text</b>')).toEqual([
    { type: 'bold', text: 'Status bar' }, { type: 'text', text: ' with ' }, { type: 'code', text: 'v0.5.5' }, { type: 'text', text: ', <b>text</b>' },
  ]);
  expect(parseInline('plain')).toEqual([{ type: 'text', text: 'plain' }]);
});
