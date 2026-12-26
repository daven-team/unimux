// A statement the user stopped is no failure in the history, whatever language the app had when it was kept.
import { expect, it } from 'vitest';
import { hasFailedInHistory } from '../src/shared/dbHistory';
import { LANGUAGES } from '../src/shared/languages';
import { translate } from '../src/shared/i18n';

it('tells a stopped statement from a failed one', () => {
  for (const { code } of LANGUAGES) expect(hasFailedInHistory({ ok: false, error: translate(code, 'Anulowano') })).toBe(false);
  // As earlier builds kept it: the word, then what the server said.
  expect(hasFailedInHistory({ ok: false, error: `${translate('pl', 'Anulowano')}: canceling statement due to user request` })).toBe(false);
  expect(hasFailedInHistory({ ok: false, error: 'SQLite: near "FRM": syntax error' })).toBe(true);
  expect(hasFailedInHistory({ ok: false })).toBe(true);
  expect(hasFailedInHistory({ ok: true })).toBe(false);
});
