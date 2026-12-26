// The tab of a new database connection. Before the first connection of all it starts with the four kinds alone. "Połącz" saves
// and connects: then the tree is open beside the first table. A connection that fails stays saved, and the form waits for the
// right values.
import { useContext, useEffect, useState } from 'react';
import type { DbConnectionInput, DbKind, DbPasswordChange } from '../../../../shared/db';
import { firstTable, newEdit, useConnectionForms, type ConnectionEdit } from '../../db/connections';
import { initDb, revealConnection, useDbStore } from '../../db/dbClient';
import { openTableTab } from '../../db/tabs';
import { useI18n } from '../../i18n';
import { openSidebarPanel } from '../../panelActions';
import { openRedisTab } from '../../redis/redisClient';
import { NewFormContext } from '../../shell/formRegistry';
import { dropForm, setFormDirty, useForms } from '../../shell/formStore';
import { useStore } from '../../store';
import { DbConnectionForm, DbKindChoice } from './DbConnectionForm';

function NewConnectionForm({ kind }: { kind: DbKind }) {
  const { tr } = useI18n();
  const [edit, setEdit] = useState<ConnectionEdit>(() => newEdit(undefined, kind));
  const [savedId, setSavedId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const saved = useStore((st) => st.s.dbConnections.find((c) => c.id === savedId));
  useEffect(() => () => useConnectionForms.setState({ asked: null }), []);
  const change = (next: Partial<ConnectionEdit>): void => {
    const now = { ...edit, ...next };
    setEdit(now);
    setProblem(null);
    setFormDirty('dbConnection', now.password !== '' || JSON.stringify(now.draft) !== JSON.stringify(newEdit(undefined, now.draft.kind).draft));
  };
  const connect = async (value: DbConnectionInput, password: DbPasswordChange): Promise<void> => {
    setProblem(null);
    const r = await window.mc.db.saveConnection(savedId ? { ...value, id: savedId } : value, password);
    if (!r.ok) { setProblem(tr(r.error === 'readOnly' ? 'Magazyn haseł baz danych jest tylko do odczytu' : 'Nie udało się zapisać zmian')); return; }
    const { id } = r.connection;
    setSavedId(id);
    setEdit((now) => ({ ...now, password: '' }));
    setFormDirty('dbConnection', false);
    useConnectionForms.setState({ asked: id });
    useDbStore.setState({ filter: '' });
    const error = await revealConnection(id);
    if (error) { setProblem(error); return; }
    const table = value.kind === 'redis' ? null : await firstTable(id);
    const isInFront = useForms.getState().front === 'dbConnection';
    dropForm('dbConnection');
    // The user went on to something else meanwhile: nothing takes its place.
    if (!isInFront) return;
    openSidebarPanel('db');
    if (value.kind === 'redis') openRedisTab(id, 'keys');
    else if (table) openTableTab(id, table.database, table.object.schema, table.object.name, table.object.kind, 'preview');
  };
  return <DbConnectionForm isNew connection={saved} edit={edit} onChange={change} submitLabel={tr('Połącz')} onSubmit={connect} problem={problem} />;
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
