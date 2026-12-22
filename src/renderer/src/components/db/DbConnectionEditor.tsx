// The connection form of the "Bazy danych" panel (1.0.0): type, name, group (its folder, which also gives the colour since
// 1.0.3), address, user, password (kept in the DB vault; the form only says whether one is saved), database or DB index, TLS,
// the SSH tunnel through a saved host, read-only and the statement timeout. "Testuj połączenie" connects with the typed values (login questions appear here) and says how it went.
// A SQLite connection (1.0.6) is a file: its path (typed, picked in the open dialog, or a new empty file), and read-only.
import { useMemo, useState } from 'react';
import { DB_DEFAULT_PORT, DB_TLS_MODES, dbConnectionToDraft, fileBaseName, dbKindLabel, isSqlKind, dbTlsModeLabel, dbTlsWarning, validateDbDraft, type DbConnectionDraft, type DbDraftField, type DbKind, type DbPasswordChange, type DbTestResult, type DbTlsMode } from '../../../../shared/db';
import type { MessageKey } from '../../../../shared/i18n';
import { dbErrorMessage, useDbStore } from '../../db/dbClient';
import { useI18n } from '../../i18n';
import { closeModal, toast, useStore } from '../../store';
import { Badge, Button, Callout, Checkbox, Dialog, Field, Input, Select, Tabs } from '../../ui';
import { DbLogin } from './DbLogin';
import { offerReconnect } from '../../db/tabs';
import './db.css';

export function DbConnectionEditor({ connectionId, kind: initialKind }: { connectionId?: string; kind?: DbKind }) {
  const { tr } = useI18n();
  const connection = useStore((st) => st.s.dbConnections.find((c) => c.id === connectionId));
  const all = useStore((st) => st.s.dbConnections);
  const hosts = useStore((st) => st.s.sshHosts);
  const vault = useDbStore((st) => st.vault);
  const groups = useMemo(() => [...new Set(all.map((c) => c.group).filter((g): g is string => !!g))].sort(), [all]);
  const [draft, setDraft] = useState<DbConnectionDraft>(() => dbConnectionToDraft(connection, connection?.kind ?? initialKind ?? 'postgres'));
  const [errors, setErrors] = useState<Partial<Record<DbDraftField, MessageKey>>>({});
  const [password, setPassword] = useState('');
  const [changePassword, setChangePassword] = useState(false);
  const [clearPassword, setClearPassword] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<DbTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [page, setPage] = useState<'general' | 'ssh' | 'advanced'>('general');
  const saved = !!connection && !!vault?.saved.includes(connection.id) && !clearPassword;
  const locked = !!connection && !!vault?.locked.includes(connection.id);
  const testSession = useDbStore((st) => (testing ? Object.values(st.sessions).find((s) => s.test && st.prompts[s.id])?.id ?? null : null));
  const set = (patch: Partial<DbConnectionDraft>) => { setDraft((d) => ({ ...d, ...patch })); setTest(null); };
  const setKind = (kind: DbKind) => set({
    kind,
    port: draft.port === String(DB_DEFAULT_PORT[draft.kind]) || !draft.port ? String(DB_DEFAULT_PORT[kind]) : draft.port,
    sshDbPort: draft.sshDbPort === String(DB_DEFAULT_PORT[draft.kind]) || !draft.sshDbPort ? String(DB_DEFAULT_PORT[kind]) : draft.sshDbPort,
    // The defaults of one kind become those of the other; what the user typed stays.
    user: kind === 'redis' && (draft.user === 'postgres' || draft.user === 'root') ? '' : kind === 'postgres' && (!draft.user || draft.user === 'root') ? 'postgres'
      : kind === 'mysql' && (!draft.user || draft.user === 'postgres') ? 'root' : draft.user,
    database: kind === 'mysql' && draft.database === 'postgres' ? '' : kind === 'postgres' && !draft.database ? 'postgres' : draft.database,
    tls: kind === 'redis' && draft.tls === 'prefer' ? 'disable' : draft.tls,
  });
  const error = (name: DbDraftField): string | undefined => (errors[name] ? tr(errors[name]!) : undefined);
  const typedPassword = (changePassword || !saved) && password ? password : null;
  const tlsWarning = dbTlsWarning(draft.kind, draft.tls);

  const validate = () => {
    const r = validateDbDraft(draft);
    if (!r.ok) {
      setErrors(r.errors);
      // The page with the first field in error comes to the front.
      setPage(r.errors.caPath ? 'ssh' : r.errors.statementTimeout && Object.keys(r.errors).length === 1 ? 'advanced' : 'general');
      return null;
    }
    setErrors({});
    return r.value;
  };
  const runTest = async () => {
    const value = validate();
    if (!value) return;
    setTesting(true);
    setTest(null);
    try {
      const pw = typedPassword !== null ? { set: typedPassword } : saved && connection ? { saved: connection.id } : null;
      setTest(await window.mc.db.testConnection(value, pw));
    } finally { setTesting(false); }
  };
  const save = async () => {
    const value = validate();
    if (!value || saving) return;
    const change: DbPasswordChange = value.kind === 'sqlite' ? { keep: true } : typedPassword !== null ? { set: typedPassword } : clearPassword ? { clear: true } : { keep: true };
    setSaving(true);
    const r = await window.mc.db.saveConnection(connection ? { ...value, id: connection.id } : value, change);
    setSaving(false);
    if (!r.ok) { toast(tr(r.error === 'readOnly' ? 'Magazyn haseł baz danych jest tylko do odczytu' : 'Nie udało się zapisać zmian'), 'error'); return; }
    setPassword('');
    closeModal();
    if (connection) void offerReconnect(connection, value);
  };
  const pickCa = async () => { const path = await window.mc.dbPickCaFile(); if (path) set({ caPath: path }); };
  const tunnel = draft.sshHostId !== null;
  const sqlite = draft.kind === 'sqlite';
  const pickSqlite = async () => { const path = await window.mc.db.sqlite.pick(); if (path) set({ path }); };
  /** A new empty database file: where the save dialog says, or (`typed`) at the path in the field. */
  const createSqlite = async (typed: boolean) => {
    const r = await window.mc.db.sqlite.create(typed ? draft.path.trim() : undefined);
    if (!r.ok) {
      if (r.error !== 'cancelled') toast(tr(r.error === 'exists' ? 'Ten plik już istnieje' : r.error === 'noFolder' ? 'Nie ma takiego folderu' : r.error === 'invalid' ? 'Podaj pełną ścieżkę pliku bazy' : 'Nie udało się utworzyć pliku'), 'error');
      return;
    }
    set({ path: r.path });
    if (!r.existed) toast(tr('Utworzono pusty plik bazy: {path}', { path: r.path }));
  };

  const hostError = tunnel ? error('sshDbHost') ?? error('sshDbPort') : error('host') ?? error('port');
  const readOnlyBox = (
    <div className="db-form-block">
      <Checkbox testId="db-field-readOnly" data-field="readOnly" checked={draft.readOnly} onChange={(readOnly) => set({ readOnly })} label={tr('Tylko do odczytu')} />
      <p className="db-hint">{tr('Bez edycji danych i bez zapytań zmieniających dane (chyba że jednorazowo na to pozwolisz).')}</p>
    </div>
  );

  return (
    <Dialog open onClose={closeModal} title={connection ? connection.name : tr('Nowe połączenie')} size="lg" testId="dialog-db-connection"
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); } }}
      footer={<>
        <Button testId="dialog-db-connection-test" className="db-foot-start" data-action="test" loading={testing} onClick={() => void runTest()}>{testing ? tr('Testowanie…') : tr('Testuj połączenie')}</Button>
        <Button testId="dialog-db-connection-cancel" onClick={closeModal}>{tr('Anuluj')}</Button>
        <Button testId="dialog-db-connection-save" variant="primary" data-action="save" disabled={saving} onClick={() => void save()}>{tr('Zapisz')}</Button>
      </>}>
      {/* A login question of "Testuj połączenie" is a form inside this one: its submit bubbles here and must not save and close. */}
      <form data-testid="db-editor" className="db-form" onSubmit={(e) => { e.preventDefault(); if (e.target === e.currentTarget) void save(); }}>
        <div className="db-form-line">
          <Field label={tr('Nazwa')}>
            <Input testId="db-field-name" data-field="name" value={draft.name} maxLength={80} placeholder={draft.kind === 'sqlite' ? fileBaseName(draft.path.trim()) : draft.sshHostId ? draft.sshDbHost : draft.host} onChange={(name) => set({ name })} />
          </Field>
          <Field label={tr('Typ')} className="db-kind-select">
            <Select testId="db-kind-select" value={draft.kind} disabled={!!connection} onChange={(e) => setKind(e.target.value as DbKind)}>
              <option value="postgres">PostgreSQL</option>
              <option value="mysql">{connection?.kind === 'mysql' ? dbKindLabel(connection) : 'MySQL / MariaDB'}</option>
              <option value="redis">Redis</option>
              <option value="sqlite">SQLite</option>
            </Select>
          </Field>
        </div>
        <Field label={tr('Grupa')}>
          <Input list="db-groups" testId="db-field-group" data-field="group" value={draft.group} maxLength={60} onChange={(group) => set({ group })} />
          <datalist id="db-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
        </Field>

        {sqlite ? (<>
          <Field label={tr('Plik bazy')} error={error('path')} hint={tr('Plik zostaje na tym komputerze. Inny program może go jednocześnie używać: zapis czeka, aż zwolni blokadę.')}>
            <Input testId="db-field-path" className="db-mono" data-field="path" value={draft.path} placeholder={tr('Pełna ścieżka pliku .db lub .sqlite')} onChange={(path) => set({ path })} />
          </Field>
          <div className="db-form-actions">
            <Button size="sm" icon="folder" data-action="sqlite-pick" onClick={() => void pickSqlite()}>{tr('Wybierz plik…')}</Button>
            <Button size="sm" icon="plus" data-action="sqlite-new" onClick={() => void createSqlite(false)}>{tr('Nowy plik…')}</Button>
          </div>
          {readOnlyBox}
        </>) : <>
          <Tabs ariaLabel={connection ? connection.name : tr('Nowe połączenie')} value={page} onChange={(id) => setPage(id as typeof page)} tabs={[
            { id: 'general', label: tr('Ogólne') },
            { id: 'ssh', label: tr('SSH i TLS') },
            { id: 'advanced', label: tr('Zaawansowane') },
          ]} />
          <div className="db-form-pages">
            <div className="db-form-page" hidden={page !== 'general'}>
              <div className="db-form-line">
                {tunnel ? (<>
                  <Field label={tr('Host')} error={hostError} hint={tr('Zwykle 127.0.0.1: baza słucha tylko na serwerze, a połączenie idzie tunelem SSH.')}>
                    <Input testId="db-field-sshDbHost" data-field="sshDbHost" value={draft.sshDbHost} onChange={(sshDbHost) => set({ sshDbHost })} />
                  </Field>
                  <Field label={tr('Port')} className="db-port">
                    <Input testId="db-field-sshDbPort" data-field="sshDbPort" value={draft.sshDbPort} inputMode="numeric" invalid={!!errors.sshDbPort} onChange={(sshDbPort) => set({ sshDbPort })} />
                  </Field>
                </>) : (<>
                  <Field label={tr('Host')} error={hostError}>
                    <Input testId="db-field-host" data-field="host" value={draft.host} invalid={!!errors.host} onChange={(host) => set({ host })} />
                  </Field>
                  <Field label={tr('Port')} className="db-port">
                    <Input testId="db-field-port" data-field="port" value={draft.port} inputMode="numeric" invalid={!!errors.port} placeholder={String(DB_DEFAULT_PORT[draft.kind])} onChange={(port) => set({ port })} />
                  </Field>
                </>)}
              </div>
              <div className="db-form-line">
                <Field label={tr('Użytkownik')} error={error('user')}>
                  <Input testId="db-field-user" data-field="user" value={draft.user} placeholder={draft.kind === 'redis' ? 'default' : ''} onChange={(user) => set({ user })} />
                </Field>
                {saved && !changePassword ? (
                  <div className="db-form-block" role="group" aria-label={tr('Hasło')}>
                    <span className="db-label">{tr('Hasło')}</span>
                    <div className="db-form-actions">
                      <Badge testId="db-field-passwordSaved" tone="ok" data-field="passwordSaved">{tr('Hasło zapisane')}</Badge>
                      <Button size="sm" onClick={() => setChangePassword(true)}>{tr('Zmień')}</Button>
                      <Button variant="ghost" size="sm" onClick={() => { setClearPassword(true); setPassword(''); }}>{tr('Usuń hasło')}</Button>
                    </div>
                  </div>
                ) : (
                  <Field label={tr('Hasło')}>
                    <Input type="password" testId="db-field-password" data-field="password" autoComplete="off" value={password} maxLength={4096} placeholder={tr('Puste: zapytamy przy łączeniu')} onChange={(v) => { setPassword(v); setTest(null); }} />
                  </Field>
                )}
              </div>
              {locked && <p className="db-hint">{tr('Nie można odczytać tego sekretu na tym komputerze. Usuń go i dodaj ponownie.')}</p>}
              {vault?.storage === 'unavailable' && <p className="db-hint">{tr('Bezpieczne przechowywanie haseł jest niedostępne na tym komputerze - hasło nie zostanie zapisane')}</p>}
              {isSqlKind(draft.kind) ? (
                <Field label={tr('Baza danych')} error={error('database')}>
                  <Input testId="db-field-database" data-field="database" value={draft.database} placeholder={draft.kind === 'mysql' ? tr('opcjonalnie') : 'postgres'}
                    title={draft.kind === 'mysql' ? tr('Puste: wszystkie bazy serwera, bez domyślnej') : undefined} onChange={(database) => set({ database })} />
                </Field>
              ) : (
                <Field label={tr('Numer bazy')} className="db-port" error={error('dbIndex')}>
                  <Input testId="db-field-dbIndex" data-field="dbIndex" value={draft.dbIndex} inputMode="numeric" onChange={(dbIndex) => set({ dbIndex })} />
                </Field>
              )}
            </div>

            <div className="db-form-page" hidden={page !== 'ssh'}>
              <Field label={tr('Połącz przez SSH')} hint={hosts.length ? undefined : tr('Najpierw dodaj host w widoku SSH')}>
                <Select value={draft.sshHostId ?? ''} onChange={(e) => set({ sshHostId: e.target.value || null })}>
                  <option value="">{tr('Bez tunelu SSH (połączenie bezpośrednie)')}</option>
                  {hosts.map((h) => <option key={h.id} value={h.id}>{`${h.label} (${h.username}@${h.address})`}</option>)}
                </Select>
              </Field>
              <div className="db-form-block">
                <Field label={tr('TLS')}>
                  <Select value={draft.tls} testId="db-field-tls" onChange={(e) => set({ tls: e.target.value as DbTlsMode })}>
                    {DB_TLS_MODES.map((m) => { const l = dbTlsModeLabel(m).label; return <option key={m} value={m}>{tr(l.key, l.params)}</option>; })}
                  </Select>
                </Field>
                <p className="db-hint" data-testid="db-field-tlsDetail" data-field="tlsDetail">{tr(dbTlsModeLabel(draft.tls).detail.key)}</p>
              </div>
              {tlsWarning && <Callout testId="db-field-tlsWarning" tone="warning" data-field="tlsWarning">{tr(tlsWarning.key)}</Callout>}
              {draft.tls === 'verify-full' && (
                <div className="db-form-line">
                  <Field label={tr('Certyfikat CA')} error={error('caPath')}>
                    <Input testId="db-field-caPath" className="db-mono" data-field="caPath" value={draft.caPath} onChange={(caPath) => set({ caPath })} />
                  </Field>
                  <Button className="db-beside-field" icon="folder" onClick={() => void pickCa()}>{tr('Wybierz plik…')}</Button>
                </div>
              )}
            </div>

            <div className="db-form-page" hidden={page !== 'advanced'}>
              {readOnlyBox}
              {isSqlKind(draft.kind) && (
                <Field label={tr('Limit czasu zapytania (s)')} error={error('statementTimeout')} hint={draft.kind === 'mysql' ? tr('MySQL ogranicza czas tylko zapytań SELECT; MariaDB wszystkich.') : undefined}>
                  <Input testId="db-field-statementTimeout" className="db-port" data-field="statementTimeout" value={draft.statementTimeout} inputMode="decimal" placeholder={tr('serwera')} onChange={(statementTimeout) => set({ statementTimeout })} />
                </Field>
              )}
            </div>
          </div>
        </>}

        {testing && <DbLogin sessionId={testSession} />}
        {test && (test.ok
          ? <div role="status"><Callout testId="db-test" tone="ok" data-test="ok">{tr('Połączenie działa')}{test.serverVersion ? ` · ${test.serverVersion}` : ''} · {test.timeMs} ms</Callout></div>
          : <Callout testId="db-test" tone="danger" data-test="error" actions={sqlite && test.error === 'dbFileMissing'
            ? <Button size="sm" data-action="sqlite-create" onClick={() => void createSqlite(true).then(() => runTest())}>{tr('Utwórz pusty plik bazy')}</Button> : undefined}>
            {dbErrorMessage(test.error, test.message, connection?.id, sqlite ? 'sqlite' : undefined)}
          </Callout>)}
      </form>
    </Dialog>
  );
}
