// The forms of database connections (1.3.0): a new one is a tab of the strip with its form in the work, an existing one is a
// detail of the right panel. What was typed into the open detail lives here: the panel may be put away while it waits.
import { create } from 'zustand';
import { hasRows } from '../../../shared/dbTabs';
import { DB_DEFAULT_PORT, dbConnectionToDraft, type DbConnection, type DbConnectionDraft, type DbKind } from '../../../shared/db';
import { buildDbTree, nodeKey, type DbTreeRow } from '../../../shared/dbTree';
import { ANY_WORK } from '../../../shared/rightPanel';
import { tr } from '../i18n';
import { openNewForm } from '../shell/formStore';
import { closeDetail, frameNow, raiseRight, showDetail, type FrameNow } from '../shell/rightPanelStore';
import { markUnsaved } from '../shell/unsavedEdits';
import { getS } from '../store';
import { runLoad, useDbStore } from './dbClient';

/** What a form of a connection holds. */
export interface ConnectionEdit {
  draft: DbConnectionDraft;
  password: string;
  /** The saved password goes with the save. */
  clearPassword: boolean;
}

interface OpenConnection extends ConnectionEdit { id: string; isChanged: boolean }

/**
 * `open`: the connection in the right panel. `trying`: the one a new form is connecting. It is in the list only because a
 * session needs a saved connection, so nothing shows it before it works, and its login questions stand in that form.
 */
export const useConnectionForms = create<{ open: OpenConnection | null; trying: string | null }>(() => ({ open: null, trying: null }));

/** Whether the form of a new connection is what the user looks at. */
export const isNewFormShown = ({ surface, workKey }: FrameNow): boolean => surface === 'form' && workKey === 'form:dbConnection';

export const newEdit = (connection?: DbConnection, kind?: DbKind): ConnectionEdit => ({ draft: dbConnectionToDraft(connection, connection?.kind ?? kind ?? 'postgres'), password: '', clearPassword: false });

/** Another kind: the defaults of the one become those of the other, and what the user typed stays. */
export function withKind(draft: DbConnectionDraft, kind: DbKind): DbConnectionDraft {
  const before = dbConnectionToDraft(undefined, draft.kind);
  const after = dbConnectionToDraft(undefined, kind);
  const next = { ...draft, kind };
  for (const field of ['user', 'database', 'tls'] as const) if (!draft[field] || draft[field] === before[field]) Object.assign(next, { [field]: after[field] });
  for (const field of ['port', 'sshDbPort'] as const) if (!draft[field] || draft[field] === String(DB_DEFAULT_PORT[draft.kind])) next[field] = String(DB_DEFAULT_PORT[kind]);
  return next;
}

/** Through an SSH host, or not any more: the address in the form stays the one that was typed. */
export function withTunnel(draft: DbConnectionDraft, sshHostId: string | null): DbConnectionDraft {
  const next = { ...draft, sshHostId };
  if ((draft.sshHostId === null) === (sshHostId === null)) return next;
  const usual = dbConnectionToDraft(undefined, draft.kind);
  for (const [direct, tunnel] of [['host', 'sshDbHost'], ['port', 'sshDbPort']] as const) {
    if (sshHostId !== null) { if (draft[tunnel] === usual[tunnel] && draft[direct] !== usual[direct]) next[tunnel] = draft[direct]; continue; }
    if (draft[tunnel] !== usual[tunnel]) next[direct] = draft[tunnel];
    next[tunnel] = usual[tunnel];
  }
  return next;
}

export const openNewConnection = (kind?: DbKind): void => openNewForm('dbConnection', kind);

const UNSAVED = 'detail:dbConnection';

/** The connection in the right panel, beside whatever is in the work. */
export async function editConnection(id: string, isByKey = false): Promise<void> {
  // A value of the table in front would lie over the form.
  const { detail } = frameNow().view;
  if (detail && detail.owner !== ANY_WORK) {
    const isClosed = closeDetail(detail.owner);
    if (isClosed !== true && !await isClosed) return;
  }
  const connection = getS().dbConnections.find((c) => c.id === id);
  if (!connection) return;
  if (useConnectionForms.getState().open?.id !== id) {
    const isFree = closeDetail(ANY_WORK);
    if (isFree !== true && !await isFree) return;
    useConnectionForms.setState({ open: { ...newEdit(connection), id, isChanged: false } });
  }
  showDetail({ kind: 'dbConnection', owner: ANY_WORK, id, title: connection.name }, {
    isDirty: () => useConnectionForms.getState().open?.isChanged === true,
    onClose: () => { markUnsaved(UNSAVED, false); useConnectionForms.setState({ open: null }); },
  });
  raiseRight(isByKey);
}

export function changeOpenConnection(change: Partial<ConnectionEdit>): void {
  const { open } = useConnectionForms.getState();
  if (!open) return;
  const next = { ...open, ...change };
  const connection = getS().dbConnections.find((c) => c.id === open.id);
  const isChanged = next.password !== '' || next.clearPassword || JSON.stringify(next.draft) !== JSON.stringify(dbConnectionToDraft(connection));
  useConnectionForms.setState({ open: { ...next, isChanged } });
  markUnsaved(UNSAVED, isChanged, tr('Niezapisane połączenie: {name}', { name: connection?.name ?? next.draft.name }));
}

/** It was saved, or the connection is gone: closes without a question. */
export function finishOpenConnection(): void {
  const { open } = useConnectionForms.getState();
  if (!open) return;
  useConnectionForms.setState({ open: { ...open, isChanged: false } });
  void closeDetail(ANY_WORK);
}

export type TableRow = Extract<DbTreeRow, { type: 'object' }>;
/** How long the lists of a new connection are waited for. */
const FIRST_TABLE_MS = 15_000;

/** The first table the tree of a connection shows, once its lists are there; null: it has none, or it takes too long. */
export async function firstTable(connectionId: string): Promise<TableRow | null> {
  const until = Date.now() + FIRST_TABLE_MS;
  while (Date.now() < until) {
    const connection = getS().dbConnections.find((c) => c.id === connectionId);
    if (!connection) return null;
    const { open, loads } = useDbStore.getState();
    const { rows, needed } = buildDbTree({ connections: [connection], open: new Set([...open, nodeKey.connection(connectionId)]), loads, filter: '', live: () => true });
    const row = rows.find((r): r is TableRow => r.type === 'object' && hasRows(r.object.kind));
    if (row) return row;
    if (needed.length) await Promise.all(needed.map((request) => runLoad(request)));
    // The panel may be reading the same lists.
    else if (rows.some((r) => r.type === 'status' && r.status === 'loading')) await new Promise((resolve) => setTimeout(resolve, 60));
    else return null;
  }
  return null;
}
