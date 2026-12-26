// What a database tab shows (1.0.0): the rows of a table, a SQL editor with its results, or the DDL of an object. The data
// and results live in db/tabs.ts, so switching tabs keeps them.
import { useFileStore } from '../../files';
import { useShownFileId } from '../../splitView';
import { DbDdlView } from './DbDdlView';
import { DbSqlView } from './DbSqlView';
import { DbTableView } from './DbTableView';
import './db.css';

export function DbTabView() {
  const shownId = useShownFileId();
  const doc = useFileStore((s) => s.documents.find((d) => d.id === shownId));
  const tab = doc?.db;
  if (!tab) return null;
  if (tab.kind === 'table') return <DbTableView key={doc.id} doc={doc} tab={tab} />;
  if (tab.kind === 'sql') return <DbSqlView key={doc.id} doc={doc} tab={tab} />;
  return <DbDdlView key={doc.id} doc={doc} tab={tab} />;
}
