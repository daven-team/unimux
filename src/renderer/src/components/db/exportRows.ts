// "Eksportuj" of a table and of a result: the rows on the screen as a file.
import { fileName } from '../../agent/chatText';
import { rowsToCsv, rowsToJson } from '../../../../shared/dbSql';
import type { DbValue } from '../../../../shared/db';
import { tr } from '../../i18n';
import { toast } from '../../store';
import type { MenuItem } from '../../ui/types';
import type { GridColumn } from './DbGrid';

async function exportRows(name: string, columns: readonly GridColumn[], rows: DbValue[][], format: 'csv' | 'json'): Promise<void> {
  const text = format === 'csv' ? rowsToCsv(columns, rows) : rowsToJson(columns, rows);
  const safe = name.replace(/[\\/:*?"<>|\0]/g, '_').slice(0, 120) || 'result';
  const r = await window.mc.dbExport(`${safe}.${format}`, text);
  if (r.ok) toast(tr('Wyeksportowano: {path}', { path: fileName(r.path ?? '') }), 'info', r.path);
  else if (!r.cancelled) toast(tr('Nie udało się zapisać pliku'), 'error');
}

/** The item for "..."; `rows` are taken when a format is chosen. */
export const exportItem = (name: string, columns: readonly GridColumn[], rows: DbValue[][]): MenuItem => ({
  id: 'export', label: tr('Eksportuj'), disabled: !rows.length,
  submenu: (['csv', 'json'] as const).map((format) => ({ id: format, label: format.toUpperCase(), onSelect: () => void exportRows(name, columns, rows, format) })),
});
