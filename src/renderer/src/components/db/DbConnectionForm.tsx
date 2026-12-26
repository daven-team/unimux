// The form of a database connection (1.0.0): the same in the work for a new one and in the right panel for a saved one. What a
// connection needs comes first, the rest waits under "Więcej". "Testuj" connects with the typed values; a login question of the
// connection stands in the place of the fields until it is answered. A SQLite connection (1.0.6) is a file: its path (typed,
// picked, or a new empty file). The password goes to the DB vault; the form only knows whether one is saved.
import { fileName } from '../../agent/chatText';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { DB_DEFAULT_PORT, DB_TLS_MODES, dbConnectionToDraft, dbTlsModeLabel, dbTlsWarning, fileBaseName, isSqlKind, validateDbDraft, type DbConnection, type DbConnectionDraft, type DbConnectionInput, type DbDraftField, type DbKind, type DbPasswordChange, type DbTestResult, type DbTlsMode } from '../../../../shared/db';
import type { MessageKey } from '../../../../shared/i18n';
import { useConnectionForms, withKind, withTunnel, type ConnectionEdit } from '../../db/connections';
import { dbErrorMessage, useDbStore } from '../../db/dbClient';
import { useI18n } from '../../i18n';
import { toast, useStore } from '../../store';
import { Button, Callout, Field, Icon, Input, Select, Switch } from '../../ui';
import { DetailForm, FormMore, FormRow } from '../../ui/DetailForm';
import { PictureChoice } from '../../ui/PictureChoice';
import { Problem } from '../../ui/Problem';
import type { Action } from '../../ui/types';
import { DbKindIcon } from './DbKindIcon';
import { DbLogin } from './DbLogin';
import './dbForm.css';

const KINDS: ReadonlyArray<{ kind: DbKind; label: string }> = [
  { kind: 'postgres', label: 'PostgreSQL' }, { kind: 'mysql', label: 'MySQL' }, { kind: 'sqlite', label: 'SQLite' }, { kind: 'redis', label: 'Redis' },
];

/** The four kinds: in a form the chosen one is marked, without `value` they are the first screen. */
export function DbKindChoice({ value, disabled, onChange }: { value?: DbKind; disabled?: boolean; onChange: (kind: DbKind) => void }) {
  const { tr } = useI18n();
  const options = KINDS.map(({ kind, label }) => ({ value: kind, label, picture: <DbKindIcon kind={kind} size={value ? 32 : 40} />, testId: `db-kind-${kind}` }));
  return <PictureChoice ariaLabel={tr('Rodzaj bazy')} options={options} value={value} disabled={disabled} onChange={onChange} />;
}

/** The fields that wait under "Więcej". */
const SELDOM: readonly DbDraftField[] = ['caPath', 'statementTimeout'];
const isSeldomUsed = (d: DbConnectionDraft): boolean => {
  const usual = dbConnectionToDraft(undefined, d.kind);
  return !!d.group || d.readOnly || (d.kind !== 'sqlite' && (d.sshHostId !== null || d.tls !== usual.tls || !!d.statementTimeout));
};

export interface DbConnectionFormProps {
  /** The saved connection; absent for a new one. */
  connection?: DbConnection;
  edit: ConnectionEdit;
  onChange: (change: Partial<ConnectionEdit>) => void;
  isNew?: boolean;
  submitLabel: string;
  onSubmit: (value: DbConnectionInput, password: DbPasswordChange) => Promise<void>;
  /** What the press of the button ended with. */
  problem?: { text: string; action?: Action } | null;
}

export function DbConnectionForm({ connection, edit, onChange, isNew = false, submitLabel, onSubmit, problem }: DbConnectionFormProps) {
  const { tr } = useI18n();
  const groupsId = useId();
  const all = useStore((st) => st.s.dbConnections);
  const hosts = useStore((st) => st.s.sshHosts);
  const vault = useDbStore((st) => st.vault);
  const groups = useMemo(() => [...new Set(all.map((c) => c.group).filter((g): g is string => !!g))].sort(), [all]);
  const [errors, setErrors] = useState<Partial<Record<DbDraftField, MessageKey>>>({});
  const [isTesting, setTesting] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [test, setTest] = useState<DbTestResult | null>(null);
  const { draft, password, clearPassword } = edit;
  const id = connection?.id;
  const trying = useConnectionForms((st) => st.trying);
  const opening = isNew ? trying : id;
  // The first field has the focus when the form opens, not each time another kind brings its own fields.
  const isFirstDrawn = useRef(true);
  useEffect(() => { isFirstDrawn.current = false; }, []);
  const autoFocus = isNew && isFirstDrawn.current;
  const isSaved = !!id && !!vault?.saved.includes(id) && !clearPassword;
  // The question of the connection that is tested, or that the button opens.
  const asking = useDbStore((st) => (isTesting || isBusy ? Object.values(st.sessions).find((s) => st.prompts[s.id] && (isTesting ? s.test : !s.test && s.connectionId === opening))?.id ?? null : null));
  const set = (patch: Partial<DbConnectionDraft>): void => { onChange({ draft: { ...draft, ...patch } }); setTest(null); };
  const text = (field: 'host' | 'port' | 'sshDbHost' | 'sshDbPort' | 'user' | 'database' | 'dbIndex' | 'name' | 'group' | 'caPath' | 'statementTimeout' | 'path') => ({
    testId: `db-field-${field}`, 'data-field': field, value: draft[field], readOnly: isBusy, onChange: (value: string) => set({ [field]: value }),
  });
  const error = (field: DbDraftField): string | undefined => (errors[field] ? tr(errors[field]!) : undefined);

  const validate = (): DbConnectionInput | null => {
    const r = validateDbDraft(draft);
    setErrors(r.ok ? {} : r.errors);
    return r.ok ? r.value : null;
  };
  const runTest = async (): Promise<void> => {
    const value = validate();
    if (!value || isTesting) return;
    setTesting(true);
    setTest(null);
    try {
      setTest(await window.mc.db.testConnection(value, password ? { set: password } : isSaved ? { saved: id! } : null));
    } finally { setTesting(false); }
  };
  const submit = async (): Promise<void> => {
    const value = validate();
    if (!value || isBusy) return;
    setTest(null);
    setBusy(true);
    try {
      await onSubmit(value, value.kind === 'sqlite' ? { keep: true } : password ? { set: password } : clearPassword ? { clear: true } : { keep: true });
    } finally { setBusy(false); }
  };

  const pickSqlite = async (): Promise<void> => { const path = await window.mc.db.sqlite.pick(); if (path) set({ path }); };
  /** A new empty database file: where the save dialog says, or (`isTyped`) at the path in the field. */
  const createSqlite = async (isTyped: boolean): Promise<void> => {
    const r = await window.mc.db.sqlite.create(isTyped ? draft.path.trim() : undefined);
    if (!r.ok) {
      if (r.error !== 'cancelled') toast(tr(r.error === 'exists' ? 'Ten plik już istnieje' : r.error === 'noFolder' ? 'Nie ma takiego folderu' : r.error === 'invalid' ? 'Podaj pełną ścieżkę pliku bazy' : 'Nie udało się utworzyć pliku'), 'error');
      return;
    }
    set({ path: r.path });
    if (!r.existed) toast(tr('Utworzono pusty plik bazy: {path}', { path: fileName(r.path) }), 'info', r.path);
  };

  const isFile = draft.kind === 'sqlite';
  const isTunnel = draft.sshHostId !== null;
  const tlsWarning = dbTlsWarning(draft.kind, draft.tls);
  const result = test ? (
    <div data-testid="db-test" data-test={test.ok ? 'ok' : 'error'} role={test.ok ? 'status' : undefined}>
      {test.ok
        ? <p className="db-test-ok"><Icon name="check" size={14} />{[tr('Połączenie działa'), test.serverVersion, `${test.timeMs} ms`].filter(Boolean).join(' · ')}</p>
        : <Problem action={isFile && test.error === 'dbFileMissing' ? { label: tr('Utwórz pusty plik bazy'), testId: 'db-create-file', onClick: () => void createSqlite(true).then(() => runTest()) } : undefined}>
          {dbErrorMessage(test.error, test.message, id, isFile ? 'sqlite' : undefined)}
        </Problem>}
    </div>
  ) : problem ? <Problem testId="db-connect-problem" action={problem.action}>{problem.text}</Problem> : null;

  let note: ReactNode = null;
  if (id && vault?.locked.includes(id)) note = tr('Nie można odczytać tego sekretu na tym komputerze. Usuń go i dodaj ponownie.');
  else if (vault?.storage === 'unavailable' && !isFile) note = tr('Bezpieczne przechowywanie haseł jest niedostępne na tym komputerze - hasło nie zostanie zapisane');

  return (
    <div data-testid="db-editor" className={`db-form ${isNew ? 'is-new' : ''}`}>
      {asking && <div className="db-form-login"><DbLogin sessionId={asking} /></div>}
      <DetailForm
        testId="dialog-db-connection"
        className={asking ? 'is-waiting' : undefined}
        aria-label={isNew ? tr('Nowe połączenie') : connection?.name}
        submitLabel={submitLabel}
        submitTestId="dialog-db-connection-save"
        onSubmit={() => void submit()}
        busy={isBusy}
        secondary={<Button variant={isNew ? 'secondary' : 'ghost'} testId="dialog-db-connection-test" data-action="test" loading={isTesting} disabled={isBusy} onClick={() => void runTest()}>{tr('Testuj')}</Button>}
        problem={result}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.currentTarget.requestSubmit(); } }}
      >
        {isNew && <DbKindChoice value={draft.kind} disabled={isBusy} onChange={(kind) => { onChange({ draft: withKind(draft, kind) }); setErrors({}); setTest(null); }} />}
        {isFile ? (
          <FormRow className="db-form-file">
            <Field label={tr('Plik bazy')} error={error('path')}><Input {...text('path')} autoFocus={autoFocus} /></Field>
            <Button data-action="sqlite-pick" disabled={isBusy} onClick={() => void pickSqlite()}>{tr('Wybierz plik…')}</Button>
            <Button variant="ghost" data-action="sqlite-new" disabled={isBusy} onClick={() => void createSqlite(false)}>{tr('Nowy plik…')}</Button>
          </FormRow>
        ) : <>
          <FormRow narrowLast className="db-form-address">
            <Field label={tr('Host')} hint={isTunnel ? tr('Adres widziany z serwera SSH') : undefined} error={error(isTunnel ? 'sshDbHost' : 'host')}><Input {...text(isTunnel ? 'sshDbHost' : 'host')} autoFocus={autoFocus} /></Field>
            <Field label={tr('Port')} error={error(isTunnel ? 'sshDbPort' : 'port')}><Input {...text(isTunnel ? 'sshDbPort' : 'port')} inputMode="numeric" placeholder={String(DB_DEFAULT_PORT[draft.kind])} /></Field>
          </FormRow>
          <FormRow>
            <Field label={tr('Użytkownik')} error={error('user')}><Input {...text('user')} placeholder={draft.kind === 'redis' ? 'default' : ''} /></Field>
            <Field label={tr('Hasło')}>
              <Input type="password" testId="db-field-password" data-field="password" data-state={isSaved ? 'saved' : undefined} autoComplete="off" readOnly={isBusy} value={password} maxLength={4096}
                placeholder={isSaved ? '••••••••••' : ''} title={isSaved ? tr('Hasło zapisane') : undefined} onChange={(next) => { onChange({ password: next }); setTest(null); }} />
            </Field>
          </FormRow>
          {note && <p className="db-hint">{note}</p>}
          {isSqlKind(draft.kind)
            ? <Field label={tr('Baza')} error={error('database')}><Input {...text('database')} placeholder={draft.kind === 'mysql' ? tr('opcjonalnie') : 'postgres'} /></Field>
            : <Field label={tr('Numer bazy')} error={error('dbIndex')}><Input {...text('dbIndex')} inputMode="numeric" /></Field>}
        </>}
        <FormMore testId="db-form-more" changed={isSeldomUsed(draft)} invalid={SELDOM.some((field) => errors[field])}>
          <Field label={tr('Nazwa')}><Input {...text('name')} maxLength={80} placeholder={isFile ? fileBaseName(draft.path.trim()) : isTunnel ? draft.sshDbHost : draft.host} /></Field>
          <Field label={tr('Grupa')}>
            <Input {...text('group')} list={groupsId} maxLength={60} />
            <datalist id={groupsId}>{groups.map((group) => <option key={group} value={group} />)}</datalist>
          </Field>
          {!isFile && <>
            <Field label={tr('Przez SSH')} hint={hosts.length ? undefined : tr('Najpierw dodaj host w panelu SSH')}>
              <Select testId="db-field-sshHost" value={draft.sshHostId ?? ''} disabled={isBusy} onChange={(e) => set(withTunnel(draft, e.target.value || null))}>
                <option value="">{tr('Nie')}</option>
                {hosts.map((host) => <option key={host.id} value={host.id}>{`${host.label} (${host.username}@${host.address})`}</option>)}
              </Select>
            </Field>
            <Field label={tr('Szyfrowanie')} hint={tr(dbTlsModeLabel(draft.tls).detail.key)}>
              <Select value={draft.tls} testId="db-field-tls" disabled={isBusy} onChange={(e) => set({ tls: e.target.value as DbTlsMode })}>
                {DB_TLS_MODES.map((mode) => { const { label } = dbTlsModeLabel(mode); return <option key={mode} value={mode}>{tr(label.key, label.params)}</option>; })}
              </Select>
            </Field>
            {tlsWarning && <Callout testId="db-field-tlsWarning" tone="warning" data-field="tlsWarning">{tr(tlsWarning.key)}</Callout>}
            {draft.tls === 'verify-full' && (
              <FormRow className="db-form-file">
                <Field label={tr('Certyfikat CA')} error={error('caPath')}><Input {...text('caPath')} /></Field>
                <Button disabled={isBusy} onClick={() => void window.mc.dbPickCaFile().then((path) => { if (path) set({ caPath: path }); })}>{tr('Wybierz plik…')}</Button>
              </FormRow>
            )}
            {isSqlKind(draft.kind) && (
              <Field label={tr('Limit czasu zapytania (s)')} error={error('statementTimeout')}><Input {...text('statementTimeout')} inputMode="decimal" placeholder={tr('serwera')} title={draft.kind === 'mysql' ? tr('MySQL ogranicza czas tylko zapytań SELECT; MariaDB wszystkich.') : undefined} /></Field>
            )}
          </>}
          <div className="db-form-switch"><span>{tr('Tylko do odczytu')}</span><Switch testId="db-field-readOnly" data-field="readOnly" checked={draft.readOnly} disabled={isBusy} label={tr('Tylko do odczytu')} onChange={(readOnly) => set({ readOnly })} /></div>
        </FormMore>
      </DetailForm>
    </div>
  );
}
