// The environment of one provider (1.3.0, plan 04): plain variables in `settings.providers[id].env`, secrets in the encrypted
// vault. A secret's value is write-only: it leaves React state as soon as the app answered and is never read back.
import { Fragment, useEffect, useId, useRef, useState, type FocusEvent, type MouseEvent } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { applyEnvPreset, envNameError, envPresetsFor, goesToGateway, type EnvPresetId, type EnvRow } from '../../../shared/providerEnv';
import { MAX_ENV_VALUE, type ProviderId } from '../../../shared/providers';
import { updateProviderPrefs } from '../../../shared/state';
import { useI18n } from '../i18n';
import { getS, update } from '../store';
import { Button, Callout, Checkbox, IconButton, Input, toast, useConfirm } from '../ui';
import { removalQuestion } from './ApiKeyRow';

type Row = EnvRow & {
  key: number;
  /** The app is saving or removing the secret; the row is locked meanwhile. */
  busy?: boolean;
  /** Why the last save or removal of the secret failed. */
  problem?: MessageKey;
};

const NOT_SAVED: MessageKey = 'Nie udało się zapisać sekretu. Spróbuj ponownie.';
const NOT_REMOVED: MessageKey = 'Nie udało się usunąć sekretu. Spróbuj ponownie.';

let nextKey = 0;
const withKeys = (rows: EnvRow[]): Row[] => rows.map((row) => ({ ...row, key: ++nextKey }));

/** Keeps the focus where it is when a row's own control is pressed: leaving the row would save it half done. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/** `secretNames`: secrets the provider needs; they are listed even while they are not set. `keyName`: the API key, which has a row of its own on the page; `isKeySaved`: the vault has it. */
export function EnvEditor({ id, secretNames = [], keyName = null, isKeySaved = false, onRemoveKey, onSecretsChanged }: { id: ProviderId; secretNames?: readonly string[]; keyName?: string | null; isKeySaved?: boolean; onRemoveKey: () => Promise<boolean>; /** The app saved or removed a secret. */ onSecretsChanged?: () => void }) {
  const { tr } = useI18n();
  const baseId = useId();
  const [rows, setRows] = useState<Row[]>(() => withKeys([
    ...(getS().settings.providers?.[id]?.env ?? []).map(({ name, value }) => ({ name, value, secret: false })),
    ...secretNames.map((name) => ({ name, value: '', secret: true })),
  ]));
  /** The rows as they are now, for work that continues after the app answered. */
  const latest = useRef(rows);
  const [unread, setUnread] = useState(false);
  /** `unread` for work that continues after the app answered; the editor may be gone then. */
  const mustRead = useRef(false);
  const alive = useRef(true);

  const change = (edit: (rows: Row[]) => Row[]) => {
    latest.current = edit(latest.current);
    setRows(latest.current);
  };
  const patch = (key: number, fields: Partial<Row>) => change((list) => list.map((row) => (row.key === key ? { ...row, ...fields } : row)));
  const rowOf = (key: number) => latest.current.find((row) => row.key === key);

  /** Lists the secrets the vault has; it may be out of reach for a while. */
  const readNames = async () => {
    const names = await window.mc.providers.secretNames(id).catch(() => null);
    if (!alive.current) return;
    mustRead.current = names === null;
    setUnread(names === null);
    if (names === null) return;
    const set = new Set(names.filter((name) => name !== keyName));
    change((list) => [
      ...list.map((row) => (row.secret && set.delete(row.name) ? { ...row, isSet: true } : row)),
      ...withKeys([...set].map((name) => ({ name, value: '', secret: true, isSet: true }))),
    ]);
  };

  useEffect(() => {
    alive.current = true;
    void readNames();
    return () => { alive.current = false; };
    // The editor of another provider is another instance (its key is the provider id).
  }, []);

  /** The error of a row's name; a stored secret keeps its name, and a row nobody typed in yet has no error. */
  const nameError = (row: Row): MessageKey | null => {
    if (row.isSet || (!row.name && !row.value)) return null;
    const before = latest.current.slice(0, latest.current.findIndex((r) => r.key === row.key));
    // The saved key would win over a variable of its name.
    return envNameError(row.name, id, [...before.map((r) => r.name), ...(keyName && isKeySaved ? [keyName] : [])]);
  };
  const usable = (row: Row) => row.name !== '' && nameError(row) === null;

  const savePlain = () => {
    const env = latest.current.filter((row) => !row.secret && usable(row)).map(({ name, value }) => ({ name, value }));
    const saved = getS().settings.providers?.[id]?.env ?? [];
    if (JSON.stringify(env) === JSON.stringify(saved)) return;
    update((s) => updateProviderPrefs(s, id, { env: env.length ? env : undefined }));
  };

  /** Hands a secret to the vault; null = saved, else why not. Never throws: an error could quote its arguments. */
  const store = async (name: string, value: string | null, failed: MessageKey): Promise<MessageKey | null> => {
    try {
      const answer = await window.mc.providers.setSecret(id, name, value);
      if (answer.ok) { onSecretsChanged?.(); return null; }
      return answer.error === 'reserved' ? 'Tej zmiennej nie można ustawić' : failed;
    } catch {
      return failed;
    }
  };

  /** The vault took a change, so it can be read again too. After the row has it: the names are merged into the rows. */
  const readAgain = () => { if (mustRead.current) void readNames(); };

  const saveSecret = async (row: Row) => {
    patch(row.key, { busy: true, problem: undefined });
    const problem = await store(row.name, row.value, NOT_SAVED);
    patch(row.key, { busy: false, value: '', ...(problem ? { problem } : { isSet: true }) });
    if (!problem) readAgain();
  };

  const save = (key: number) => {
    const row = rowOf(key);
    if (row?.secret && !row.busy && row.value && usable(row)) void saveSecret(row);
    savePlain();
  };

  /** The value of a plain row moves to the vault first; it stays plain when the vault refuses it, so nothing is lost. */
  const toggleSecret = async (key: number, secret: boolean) => {
    patch(key, { secret, problem: undefined });
    const row = rowOf(key);
    if (row && secret && row.value && usable(row)) {
      const plain = (getS().settings.providers?.[id]?.env ?? []).some((e) => e.name === row.name);
      patch(key, { busy: true });
      const problem = await store(row.name, row.value, NOT_SAVED);
      if (problem) patch(key, { busy: false, problem, ...(plain ? { secret: false } : { value: '' }) });
      else {
        patch(key, { busy: false, value: '', isSet: true });
        readAgain();
      }
    }
    savePlain();
  };

  const remove = async (row: Row) => {
    if (row.isSet) {
      patch(row.key, { busy: true, problem: undefined });
      const problem = await store(row.name, null, NOT_REMOVED);
      if (problem) { patch(row.key, { busy: false, problem }); return; }
    }
    change((list) => list.filter((r) => r.key !== row.key));
    if (row.isSet) readAgain();
    savePlain();
  };

  const add = () => change((list) => [...list, ...withKeys([{ name: '', value: '', secret: false }])]);
  const addPreset = (preset: EnvPresetId) => change((list) => {
    const next = applyEnvPreset(list, preset, isKeySaved ? keyName : null);
    return [...list, ...withKeys(next.slice(list.length))];
  });

  const confirm = useConfirm();
  const [removingKey, setRemovingKey] = useState(false);
  /** The gateway gets no key then, as its preset has it. `onRemoveKey` has written that empty one already. */
  const removeKey = async () => {
    if (!keyName || !(await confirm(removalQuestion(tr)))) return;
    setRemovingKey(true);
    const ok = await onRemoveKey();
    setRemovingKey(false);
    if (!ok) { toast({ tone: 'danger', text: tr('Nie udało się usunąć klucza. Spróbuj ponownie.') }); return; }
    change((list) => (list.some((row) => row.name.toUpperCase() === keyName) ? list : [...list, ...withKeys([{ name: keyName, value: '', secret: false }])]));
  };

  /** Leaving a row saves it; moving between its own fields does not. */
  const leave = (key: number) => (e: FocusEvent<HTMLDivElement>) => {
    if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) save(key);
  };

  const sharesKey = isKeySaved && goesToGateway(keyName, rows.map(({ name }) => ({ name })));

  return (
    <div className="providers-env" data-testid="provider-env">
      <p className="providers-note">{tr('Agent może odczytać swoje zmienne środowiskowe, także sekrety. Dodawaj tylko te, których potrzebuje.')}</p>
      {id === 'codex' && <p className="providers-note">{tr('Codex łączy się z bramką przez ustawienia -c, które unimux dodaje sam.')}</p>}
      {unread && <Callout tone="danger">{tr('Nie udało się odczytać listy sekretów.')}</Callout>}
      {rows.length > 0 && (
        <div className="providers-env-rows">
          {rows.map((row) => {
            const error = nameError(row) ?? row.problem;
            const errorId = `${baseId}-${row.key}`;
            const wrongName = nameError(row) !== null;
            return (
              <Fragment key={row.key}>
                <div className="providers-env-row" data-testid="provider-env-row" onBlur={leave(row.key)}>
                  <Input
                    className="providers-env-name"
                    value={row.name}
                    placeholder={tr('Nazwa zmiennej')}
                    aria-label={tr('Nazwa zmiennej')}
                    aria-describedby={error ? errorId : undefined}
                    invalid={wrongName}
                    // A stored secret cannot be renamed: its value is not known here.
                    readOnly={row.isSet || row.busy}
                    maxLength={128}
                    // Counts when the row appears: only one added by "Dodaj zmienną" has no name then.
                    autoFocus={row.name === ''}
                    testId="provider-env-name"
                    onChange={(name) => patch(row.key, { name: name.trim() })}
                    onKeyDown={(e) => { if (e.key === 'Enter') save(row.key); }}
                  />
                  <Input
                    className="providers-env-value"
                    type={row.secret ? 'password' : 'text'}
                    value={row.value}
                    placeholder={row.isSet ? tr('ustawiono') : undefined}
                    aria-label={tr('Wartość zmiennej {name}', { name: row.name })}
                    autoComplete="off"
                    readOnly={row.busy}
                    maxLength={MAX_ENV_VALUE}
                    testId="provider-env-value"
                    onChange={(value) => patch(row.key, { value, problem: undefined })}
                    onKeyDown={(e) => { if (e.key === 'Enter') save(row.key); }}
                  />
                  <span className="providers-env-actions" onMouseDown={keepFocus}>
                    <Checkbox
                      checked={row.secret}
                      label={tr('Sekret')}
                      disabled={row.isSet || row.busy}
                      testId="provider-env-secret"
                      onChange={(secret) => void toggleSecret(row.key, secret)}
                    />
                    <IconButton icon="trash" size="sm" label={tr('Usuń zmienną {name}', { name: row.name })} disabled={row.busy} testId="provider-env-remove" onClick={() => void remove(row)} />
                  </span>
                </div>
                {error && <div id={errorId} role="alert" className="providers-env-error">{tr(error)}</div>}
              </Fragment>
            );
          })}
        </div>
      )}
      {sharesKey && (
        <Callout tone="info" testId="provider-env-key" actions={<Button size="sm" loading={removingKey} testId="provider-env-key-remove" onClick={() => void removeKey()}>{tr('Usuń klucz')}</Button>}>
          {tr('Do bramki trafi też zapisany klucz API.')}
        </Callout>
      )}
      <div className="providers-actions">
        <Button icon="plus" size="sm" testId="provider-env-add" onClick={add}>{tr('Dodaj zmienną')}</Button>
        {envPresetsFor(id).map((preset) => (
          <Button key={preset.id} variant="ghost" size="sm" icon="plus" testId={`provider-env-preset-${preset.id}`} onClick={() => addPreset(preset.id)}>{tr(preset.labelKey)}</Button>
        ))}
      </div>
      <p className="providers-note">{tr('Zmiany działają od następnego uruchomienia komórki.')}</p>
    </div>
  );
}
