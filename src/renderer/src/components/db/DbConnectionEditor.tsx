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
import { IX } from '../icons';
import { Select } from '../Select';
import { DbLogin } from './DbLogin';
import { offerReconnect } from '../../db/tabs';
import '../ssh/ssh.css';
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
  const field = (name: DbDraftField) => errors[name] && <div className="ssh-error" role="alert">{tr(errors[name]!)}</div>;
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

  return (
    <div data-testid="dialog-db-connection" className="modal db-editor" role="dialog" aria-label={connection ? connection.name : tr('Nowe połączenie')}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); } }}>
      <div className="modal-head">
        <h3 data-testid="dialog-db-connection-title">{connection ? connection.name : tr('Nowe połączenie')}</h3>
        <button data-testid="dialog-db-connection-close" className="btn ghost icon" aria-label={tr('Zamknij')} onClick={closeModal}><IX /></button>
      </div>
      {/* A login question of "Testuj połączenie" is a form inside this one: its submit bubbles here and must not save and close. */}
      <form data-testid="db-editor" className="modal-body db-form" onSubmit={(e) => { e.preventDefault(); if (e.target === e.currentTarget) void save(); }}>
        <div className="db-form-grid">
          <span className="db-label">{tr('Nazwa')}</span>
          <div className="db-line">
            <input className="input grow" data-testid="db-field-name" data-field="name" value={draft.name} maxLength={80} placeholder={draft.kind === 'sqlite' ? fileBaseName(draft.path.trim()) : draft.sshHostId ? draft.sshDbHost : draft.host} onChange={(e) => set({ name: e.target.value })} />
            <Select testId="db-kind-select" className="select db-kind-select" value={draft.kind} data-field="kind" aria-label={tr('Typ')} disabled={!!connection} onChange={(e) => setKind(e.target.value as DbKind)}>
              <option value="postgres">PostgreSQL</option>
              <option value="mysql">{connection?.kind === 'mysql' ? dbKindLabel(connection) : 'MySQL / MariaDB'}</option>
              <option value="redis">Redis</option>
              <option value="sqlite">SQLite</option>
            </Select>
          </div>
          <span className="db-label">{tr('Grupa')}</span>
          <div className="db-line">
            <input className="input grow" list="db-groups" data-testid="db-field-group" data-field="group" value={draft.group} maxLength={60} onChange={(e) => set({ group: e.target.value })} />
            <datalist id="db-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
          </div>
        </div>

        {sqlite ? (
          <div className="db-form-grid">
            <span className="db-label">{tr('Plik bazy')}</span>
            <div className="db-line">
              <input className="input grow mono" data-testid="db-field-path" data-field="path" value={draft.path} spellCheck={false} placeholder={tr('Pełna ścieżka pliku .db lub .sqlite')} onChange={(e) => set({ path: e.target.value })} />
            </div>
            {errors.path && <><span />{field('path')}</>}
            <span />
            <div className="db-line">
              <button type="button" className="btn small" data-action="sqlite-pick" onClick={() => void pickSqlite()}>{tr('Wybierz plik…')}</button>
              <button type="button" className="btn small" data-action="sqlite-new" onClick={() => void createSqlite(false)}>{tr('Nowy plik…')}</button>
            </div>
            <span />
            <label className="check"><input type="checkbox" data-testid="db-field-readOnly" data-field="readOnly" checked={draft.readOnly} onChange={(e) => set({ readOnly: e.target.checked })} />{tr('Tylko do odczytu')}</label>
            <span /><span className="ssh-card-hint">{tr('Bez edycji danych i bez zapytań zmieniających dane (chyba że jednorazowo na to pozwolisz).')}</span>
            <span /><span className="ssh-card-hint">{tr('Plik zostaje na tym komputerze. Inny program może go jednocześnie używać: zapis czeka, aż zwolni blokadę.')}</span>
          </div>
        ) : <>
        <div className="db-tabs" role="tablist">
          {(['general', 'ssh', 'advanced'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={page === t} className={`db-tab-btn ${page === t ? 'on' : ''}`} onClick={() => setPage(t)}>
              {tr(t === 'general' ? 'Ogólne' : t === 'ssh' ? 'SSH i TLS' : 'Zaawansowane')}
            </button>
          ))}
        </div>

        <div className="db-form-grid" hidden={page !== 'general'}>
          <span className="db-label">{tr('Host')}</span>
          {tunnel ? (
            <div className="db-line">
              <input className="input grow" data-testid="db-field-sshDbHost" data-field="sshDbHost" value={draft.sshDbHost} spellCheck={false} title={tr('Zwykle 127.0.0.1: baza słucha tylko na serwerze, a połączenie idzie tunelem SSH.')} onChange={(e) => set({ sshDbHost: e.target.value })} />
              <span className="db-label inline">{tr('Port')}</span>
              <input className="input db-port" data-testid="db-field-sshDbPort" data-field="sshDbPort" value={draft.sshDbPort} inputMode="numeric" onChange={(e) => set({ sshDbPort: e.target.value })} />
            </div>
          ) : (
            <div className="db-line">
              <input className="input grow" data-testid="db-field-host" data-field="host" value={draft.host} spellCheck={false} onChange={(e) => set({ host: e.target.value })} />
              <span className="db-label inline">{tr('Port')}</span>
              <input className="input db-port" data-testid="db-field-port" data-field="port" value={draft.port} inputMode="numeric" placeholder={String(DB_DEFAULT_PORT[draft.kind])} onChange={(e) => set({ port: e.target.value })} />
            </div>
          )}
          {(tunnel ? errors.sshDbHost || errors.sshDbPort : errors.host || errors.port) && <><span /><div>{tunnel ? <>{field('sshDbHost')}{field('sshDbPort')}</> : <>{field('host')}{field('port')}</>}</div></>}
          {tunnel && <><span /><span className="ssh-card-hint">{tr('Zwykle 127.0.0.1: baza słucha tylko na serwerze, a połączenie idzie tunelem SSH.')}</span></>}
          <span className="db-label">{tr('Użytkownik')}</span>
          <div className="db-line">
            <input className="input grow" data-testid="db-field-user" data-field="user" value={draft.user} spellCheck={false} placeholder={draft.kind === 'redis' ? 'default' : ''} onChange={(e) => set({ user: e.target.value })} />
          </div>
          {errors.user && <><span />{field('user')}</>}
          <span className="db-label">{tr('Hasło')}</span>
          <div className="db-line">
            {saved && !changePassword ? (<>
              <span className="db-saved-pw" data-testid="db-field-passwordSaved" data-field="passwordSaved">{tr('Hasło zapisane')}</span>
              <button type="button" className="btn small" onClick={() => setChangePassword(true)}>{tr('Zmień')}</button>
              <button type="button" className="btn small ghost" onClick={() => { setClearPassword(true); setPassword(''); }}>{tr('Usuń hasło')}</button>
            </>) : (
              <input className="input grow" type="password" data-testid="db-field-password" data-field="password" autoComplete="off" value={password} maxLength={4096}
                placeholder={tr('Puste: zapytamy przy łączeniu')} onChange={(e) => { setPassword(e.target.value); setTest(null); }} />
            )}
          </div>
          {locked && <><span /><span className="ssh-card-hint">{tr('Nie można odczytać tego sekretu na tym komputerze. Usuń go i dodaj ponownie.')}</span></>}
          {vault?.storage === 'unavailable' && <><span /><span className="ssh-card-hint">{tr('Bezpieczne przechowywanie haseł jest niedostępne na tym komputerze - hasło nie zostanie zapisane')}</span></>}
          {isSqlKind(draft.kind) ? (<>
            <span className="db-label">{tr('Baza danych')}</span>
            <div className="db-line"><input className="input grow" data-testid="db-field-database" data-field="database" value={draft.database} spellCheck={false} placeholder={draft.kind === 'mysql' ? tr('opcjonalnie') : 'postgres'}
              title={draft.kind === 'mysql' ? tr('Puste: wszystkie bazy serwera, bez domyślnej') : undefined} onChange={(e) => set({ database: e.target.value })} /></div>
            {errors.database && <><span />{field('database')}</>}
          </>) : (<>
            <span className="db-label">{tr('Numer bazy')}</span>
            <div className="db-line"><input className="input db-port" data-testid="db-field-dbIndex" data-field="dbIndex" value={draft.dbIndex} inputMode="numeric" onChange={(e) => set({ dbIndex: e.target.value })} /></div>
            {errors.dbIndex && <><span />{field('dbIndex')}</>}
          </>)}
        </div>

        <div className="db-form-grid" hidden={page !== 'ssh'}>
          <span className="db-label">{tr('Połącz przez SSH')}</span>
          <div className="db-line">
            <Select className="select grow" value={draft.sshHostId ?? ''} aria-label={tr('Połącz przez SSH')} onChange={(e) => set({ sshHostId: e.target.value || null })}>
              <option value="">{tr('Bez tunelu SSH (połączenie bezpośrednie)')}</option>
              {hosts.map((h) => <option key={h.id} value={h.id}>{`${h.label} (${h.username}@${h.address})`}</option>)}
            </Select>
          </div>
          {!hosts.length && <><span /><span className="ssh-card-hint">{tr('Najpierw dodaj host w widoku SSH')}</span></>}
          <span className="db-label">{tr('TLS')}</span>
          <div className="db-line">
            <Select className="select grow" value={draft.tls} testId="db-field-tls" data-field="tls" onChange={(e) => set({ tls: e.target.value as DbTlsMode })}>
              {DB_TLS_MODES.map((m) => { const l = dbTlsModeLabel(m).label; return <option key={m} value={m}>{tr(l.key, l.params)}</option>; })}
            </Select>
          </div>
          <span /><span className="ssh-card-hint" data-testid="db-field-tlsDetail" data-field="tlsDetail">{tr(dbTlsModeLabel(draft.tls).detail.key)}</span>
          {tlsWarning && <><span /><span className="ssh-banner-warn" data-testid="db-field-tlsWarning" data-field="tlsWarning" role="note">{tr(tlsWarning.key)}</span></>}
          {draft.tls === 'verify-full' && (<>
            <span className="db-label">{tr('Certyfikat CA')}</span>
            <div className="db-line">
              <input className="input grow mono" data-testid="db-field-caPath" data-field="caPath" value={draft.caPath} spellCheck={false} onChange={(e) => set({ caPath: e.target.value })} />
              <button type="button" className="btn small" onClick={() => void pickCa()}>{tr('Wybierz plik…')}</button>
            </div>
            {errors.caPath && <><span />{field('caPath')}</>}
          </>)}
        </div>

        <div className="db-form-grid" hidden={page !== 'advanced'}>
          <span />
          <label className="check"><input type="checkbox" data-testid="db-field-readOnly" data-field="readOnly" checked={draft.readOnly} onChange={(e) => set({ readOnly: e.target.checked })} />{tr('Tylko do odczytu')}</label>
          <span /><span className="ssh-card-hint">{tr('Bez edycji danych i bez zapytań zmieniających dane (chyba że jednorazowo na to pozwolisz).')}</span>
          {isSqlKind(draft.kind) && (<>
            <span className="db-label">{tr('Limit czasu zapytania (s)')}</span>
            <div className="db-line"><input className="input db-port" data-testid="db-field-statementTimeout" data-field="statementTimeout" value={draft.statementTimeout} inputMode="decimal" placeholder={tr('serwera')} onChange={(e) => set({ statementTimeout: e.target.value })} /></div>
            {errors.statementTimeout && <><span />{field('statementTimeout')}</>}
            {draft.kind === 'mysql' && <><span /><span className="ssh-card-hint">{tr('MySQL ogranicza czas tylko zapytań SELECT; MariaDB wszystkich.')}</span></>}
          </>)}
        </div>
        </>}

        {testing && <DbLogin sessionId={testSession} />}
        {test && (test.ok
          ? <div data-testid="db-test" className="db-test ok" role="status" data-test="ok">{tr('Połączenie działa')}{test.serverVersion ? ` · ${test.serverVersion}` : ''} · {test.timeMs} ms</div>
          : <div data-testid="db-test" className="db-test error" role="alert" data-test="error">
            <span className="db-test-text">{dbErrorMessage(test.error, test.message, connection?.id, sqlite ? 'sqlite' : undefined)}</span>
            {sqlite && test.error === 'dbFileMissing' && <button type="button" className="btn small" data-action="sqlite-create" onClick={() => void createSqlite(true).then(() => runTest())}>{tr('Utwórz pusty plik bazy')}</button>}
          </div>)}
      </form>
      <div data-testid="dialog-db-connection-foot" className="modal-foot">
        <button data-testid="dialog-db-connection-test" type="button" className="btn" data-action="test" disabled={testing} onClick={() => void runTest()}>{testing ? tr('Testowanie…') : tr('Testuj połączenie')}</button>
        <span className="grow" />
        <button data-testid="dialog-db-connection-cancel" type="button" className="btn" onClick={closeModal}>{tr('Anuluj')}</button>
        <button data-testid="dialog-db-connection-save" type="button" className="btn primary" data-action="save" disabled={saving} onClick={() => void save()}>{tr('Zapisz')}</button>
      </div>
    </div>
  );
}
