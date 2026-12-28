// The tab of a new database connection. Before the first connection of all it starts with the four kinds alone. "Połącz" tries
// the connection out: once it works it is in the list, the tree is open and the first table beside it. One that fails leaves
// nothing behind, and the form keeps every value; "Zapisz mimo to" is for a server that cannot be reached right now.
import { useContext, useEffect, useRef, useState } from 'react';
import type { DbConnectionInput, DbKind, DbPasswordChange } from '../../../../shared/db';
import { firstTable, isNewFormShown, newEdit, useConnectionForms, type ConnectionEdit } from '../../db/connections';
import { initDb, revealConnection, useDbStore } from '../../db/dbClient';
import { openTableTab } from '../../db/tabs';
import { useI18n } from '../../i18n';
import { openSidebarPanel } from '../../panelActions';
import { openRedisTab } from '../../redis/redisClient';
import { NewFormContext } from '../../shell/formRegistry';
import { dropForm, setFormDirty } from '../../shell/formStore';
import { frameNow } from '../../shell/rightPanelStore';
import { getUi, useStore } from '../../store';
import { DbConnectionForm, DbKindChoice, type DbConnectionFormProps } from './DbConnectionForm';

const TREE = '[data-testid="db-tree"]';
const GRID = '[data-testid^="db-tab-"] [data-testid="db-grid"]';
const KEYS = '[data-testid="redis-search"] input';
/** How long what opens after a connection is waited for. */
const FOCUS_MS = 5000;

/** The form that had the focus is gone: what came in its place takes it once it is drawn, unless the user went on by then. */
function handFocusTo(selector: string, until = Date.now() + FOCUS_MS): void {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest('.new-form')) return;
    const target = document.querySelector<HTMLElement>(selector);
    if (target) target.focus({ preventScroll: true }); else if (Date.now() < until) handFocusTo(selector, until);
  });
}

/** The connection being tried did not work, or nobody waits for it any more: it goes, and nothing shows it until then. */
async function dropTried(): Promise<void> {
  const { trying } = useConnectionForms.getState();
  if (!trying) return;
  await window.mc.db.deleteConnection(trying).catch(() => undefined);
  if (useConnectionForms.getState().trying === trying) useConnectionForms.setState({ trying: null });
}

function NewConnectionForm({ kind }: { kind: DbKind }) {
  const { tr } = useI18n();
  const [edit, setEdit] = useState<ConnectionEdit>(() => newEdit(undefined, kind));
  const [problem, setProblem] = useState<DbConnectionFormProps['problem']>(null);
  /** This form, not another one that was opened after it. */
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => { isOpen.current = false; void dropTried(); };
  }, []);
  const change = (next: Partial<ConnectionEdit>): void => {
    const now = { ...edit, ...next };
    setEdit(now);
    setProblem(null);
    setFormDirty('dbConnection', now.password !== '' || JSON.stringify(now.draft) !== JSON.stringify(newEdit(undefined, now.draft.kind).draft));
  };
  const save = async (value: DbConnectionInput, password: DbPasswordChange): Promise<string | null> => {
    const r = await window.mc.db.saveConnection(value, password);
    if (r.ok) return r.connection.id;
    setProblem({ text: tr(r.error === 'readOnly' ? 'Magazyn haseł baz danych jest tylko do odczytu' : 'Nie udało się zapisać zmian') });
    return null;
  };
  /** Closes the form. The tree comes up beside it, unless the user went on to something else: then nothing takes its place. */
  const finish = (): boolean => {
    const isShown = isNewFormShown(frameNow()) && !getUi().settingsActive;
    dropForm('dbConnection');
    if (isShown) openSidebarPanel('db');
    return isShown;
  };
  const saveAnyway = async (value: DbConnectionInput, password: DbPasswordChange): Promise<void> => {
    const id = await save(value, password);
    if (id && isOpen.current && finish()) handFocusTo(TREE);
  };
  const connect = async (value: DbConnectionInput, password: DbPasswordChange): Promise<void> => {
    setProblem(null);
    const id = await save(value, password);
    if (!id) return;
    useConnectionForms.setState({ trying: id });
    if (!isOpen.current) { await dropTried(); return; }
    const error = await revealConnection(id);
    if (!isOpen.current) return;
    if (error) {
      await dropTried();
      setProblem({ text: error, action: { label: tr('Zapisz mimo to'), testId: 'db-save-anyway', onClick: () => void saveAnyway(value, password) } });
      return;
    }
    useConnectionForms.setState({ trying: null });
    useDbStore.setState({ filter: '' });
    const table = value.kind === 'redis' ? null : await firstTable(id);
    if (!isOpen.current || !finish()) return;
    if (value.kind === 'redis') openRedisTab(id, 'keys');
    else if (table) openTableTab(id, table.database, table.object.schema, table.object.name, table.object.kind, 'preview');
    handFocusTo(value.kind === 'redis' ? KEYS : table ? GRID : TREE);
  };
  return <DbConnectionForm isNew edit={edit} onChange={change} submitLabel={tr('Połącz')} onSubmit={connect} problem={problem} />;
}

export default function NewDbConnection() {
  const { tr } = useI18n();
  const initial = useContext(NewFormContext)?.initial as DbKind | undefined;
  const hasConnections = useStore((st) => st.s.dbConnections.length > 0);
  const [chosen, setChosen] = useState<DbKind | null>(() => initial ?? (hasConnections ? 'postgres' : null));
  useEffect(initDb, []);
  // Asked for by name while the four kinds wait here: that one.
  const kind = chosen ?? initial;
  if (kind) return <NewConnectionForm kind={kind} />;
  return (
    <div className="db-start" data-testid="db-empty">
      <h1 className="db-start__title">{tr('Połącz się z bazą danych')}</h1>
      <DbKindChoice onChange={setChosen} />
    </div>
  );
}
