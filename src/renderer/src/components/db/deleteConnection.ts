// The question before a saved connection is deleted: what goes with it.
import type { DbConnection } from '../../../../shared/db';
import { openTransactions, stagedTabsOf } from '../../db/tabs';
import { tr } from '../../i18n';
import { askChoice, toast } from '../../store';

export async function deleteConnection(c: DbConnection): Promise<void> {
  const tx = openTransactions(c.id);
  const staged = stagedTabsOf(c.id);
  const body = [tr('Zapisane hasło też zostanie usunięte. Otwarte karty tego połączenia przestaną działać.'),
    ...(tx ? [tr('Otwarte transakcje: {count}. Zostaną wycofane (ROLLBACK).', { count: tx })] : []),
    ...(staged ? [tr('Tabele z niezapisanymi zmianami: {count}. Zmian nie będzie można zapisać.', { count: staged })] : [])].join('\n');
  const choice = await askChoice(tr('Usunąć połączenie {name}?', { name: c.name }), body, [
    { label: tr('Usuń połączenie'), value: 'delete', danger: true },
  ]);
  if (choice !== 'delete') return;
  const r = await window.mc.db.deleteConnection(c.id);
  if (!r.ok) toast(tr('Nie udało się zapisać zmian'), 'error');
}
