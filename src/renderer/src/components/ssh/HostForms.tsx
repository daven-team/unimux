// The form of an SSH host: the same in the work for a new one and in the right panel for a saved one. What every host needs comes
// first, the rest waits under "Więcej". The password is write-only (D6): it goes to the vault with the form, a saved one is a
// mask. An identity picked under the user name stands in for the user name, the password and the key.
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import type { MessageKey } from '../../../../shared/i18n';
import { hostFormDirty, hostToDraft, READ_ONLY_VAULT_HINT, userAtEndpoint, validateHostDraft, type HostDraftField, type SshHost, type SshHostDraft } from '../../../../shared/ssh';
import type { SshIdentity } from '../../../../shared/sshIdentity';
import { addSshHost, duplicateSshHost, PROJECT_COLORS, uid, updateSshHost } from '../../../../shared/state';
import { useI18n } from '../../i18n';
import { openSftp } from '../../sftp';
import { dropForm, setFormDirty } from '../../shell/formStore';
import { RightHead } from '../../shell/RightHead';
import { closeDetail } from '../../shell/rightPanelStore';
import { confirmRemoveSshHost, openHostInCell, openSshPanel } from '../../ssh';
import { changeSshDetail, finishSshDetail, useSshDetail } from '../../sshDetails';
import { useSshStore } from '../../sshStore';
import { toast, update, useStore } from '../../store';
import { Button, Chip, Field, Icon, Input, Switch, Textarea } from '../../ui';
import { DetailForm, FormMore, FormRow } from '../../ui/DetailForm';
import { ColorPicker } from '../ColorPicker';
import { IdentityChip, KeyField, PasswordField, UsernameField } from './CredentialFields';
import { useClearWhenHidden, useDetailShown, useFormShown } from './paneVisibility';
import { revealInSshPanel } from './panelRows';
import { SshThemeSelect } from './SshThemePicker';
import './ssh.css';
import './sshForms.css';

/** The colour the palette opens with while the host has none. */
const PALETTE_START = PROJECT_COLORS[0];

/** What the form holds; `tag` is the one being typed. */
interface HostEdit { draft: SshHostDraft; tag: string }
interface HostSecret { password: string; /** The saved password goes with the save. */ clearPassword: boolean }
const NO_SECRET: HostSecret = { password: '', clearPassword: false };

const isSeldomUsed = (d: SshHostDraft, hasIdentity: boolean): boolean =>
  (!hasIdentity && !!d.keyId) || !!d.group || d.tags.length > 0 || !!d.color || !!d.startupCommand || d.reconnectOnStart || d.sftpSudo === true || !!d.theme;

function HostForm({ host, edit, secret, onEdit, onSecret, onSaved, submitLabel, submit, secondary }: {
  /** The saved host; absent for a new one. */
  host?: SshHost;
  edit: HostEdit;
  secret: HostSecret;
  onEdit: (edit: HostEdit) => void;
  onSecret: (secret: HostSecret) => void;
  onSaved: (hostId: string, isConnecting: boolean) => void;
  submitLabel: string;
  /** What the filled button does. */
  submit: 'save' | 'connect';
  secondary: (save: (isConnecting: boolean) => void, isBusy: boolean) => ReactNode;
}) {
  const { tr } = useI18n();
  const groupsId = useId();
  const allHosts = useStore((st) => st.s.sshHosts);
  const identities = useStore((st) => st.s.sshIdentities);
  const vault = useSshStore((st) => st.vault);
  const groups = useMemo(() => [...new Set(allHosts.map((h) => h.group).filter((g): g is string => !!g))].sort(), [allHosts]);
  const [errors, setErrors] = useState<Partial<Record<HostDraftField, MessageKey>>>({});
  const [isBusy, setBusy] = useState(false);
  const { draft, tag } = edit;
  const set = (patch: Partial<SshHostDraft>): void => onEdit({ tag, draft: { ...draft, ...patch } });
  // An identity deleted while the form is open counts as detached.
  const identity = draft.identityId ? identities.find((i) => i.id === draft.identityId) : undefined;
  const error = (field: HostDraftField): string | undefined => (errors[field] ? tr(errors[field]!) : undefined);

  const save = async (isConnecting: boolean): Promise<void> => {
    if (isBusy) return;
    // A picked identity decides the user name the host mirrors.
    const r = validateHostDraft(identity ? { ...draft, username: identity.username } : { ...draft, identityId: undefined });
    setErrors(r.ok ? {} : r.errors);
    if (!r.ok) return;
    // An identity brings its own password: what was typed for the host is not stored then.
    const typed = identity ? '' : secret.password;
    const isCleared = !identity && secret.clearPassword;
    setBusy(true);
    onSecret(NO_SECRET);
    const now = Date.now();
    const id = host?.id ?? uid();
    if (host) update((s) => updateSshHost(s, id, { group: undefined, tags: undefined, keyId: undefined, identityId: undefined, startupCommand: undefined, color: undefined, reconnectOnStart: undefined, sftpSudo: undefined, sftpCommand: undefined, theme: undefined, ...r.value }, now));
    else update((s) => addSshHost(s, { id, ...r.value, createdAt: now, updatedAt: now }));
    try {
      // Sent after the state edit (main handles both in order), so main already knows a new host when its password arrives.
      if (typed) {
        const result = await window.mc.ssh.setPassword(id, typed);
        if (!result.ok) toast(tr(result.error === 'readOnly' ? READ_ONLY_VAULT_HINT : result.error === 'failed' ? 'Nie udało się zapisać zmian' : 'Nieprawidłowe dane'), 'error');
      } else if (isCleared && !(await window.mc.ssh.clearPassword(id)).ok) toast(tr('Nie udało się zapisać zmian'), 'error');
    } finally { setBusy(false); }
    onSaved(id, isConnecting);
  };
  const pickIdentity = (picked: SshIdentity): void => {
    set({ identityId: picked.id, username: picked.username });
    onSecret(NO_SECRET);
    setErrors((e) => ({ ...e, username: undefined }));
  };
  const addTag = (): void => {
    const next = tag.trim();
    if (tag) onEdit({ tag: '', draft: next && !draft.tags.includes(next) ? { ...draft, tags: [...draft.tags, next] } : draft });
  };
  const toggle = (field: 'reconnectOnStart' | 'sftpSudo', label: string) => (
    <div className="ssh-form-switch"><span aria-hidden="true">{label}</span><Switch data-field={field} checked={draft[field] === true} label={label} onChange={(on) => set({ [field]: on })} /></div>
  );

  return (
    <DetailForm testId="ssh-editor" className={host ? undefined : 'ssh-new'} aria-label={host?.label ?? tr('Nowy host')} submitLabel={submitLabel} submitTestId={`ssh-editor-${submit}`} busy={isBusy}
      onSubmit={() => void save(submit === 'connect')} secondary={secondary((isConnecting) => void save(isConnecting), isBusy)}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.currentTarget.requestSubmit(); } }}>
      <FormRow narrowLast>
        <Field label={tr('Adres')} error={error('address')}><Input testId="ssh-field-address" data-field="address" value={draft.address} autoFocus={!host} onChange={(address) => set({ address })} /></Field>
        <Field label={tr('Port')} error={error('port')}><Input testId="ssh-field-port" data-field="port" value={draft.port} inputMode="numeric" placeholder="22" maxLength={5} onChange={(port) => set({ port })} /></Field>
      </FormRow>
      <Field label={tr('Nazwa')}><Input testId="ssh-field-label" data-field="label" value={draft.label} maxLength={80} placeholder={draft.address.trim()} onChange={(label) => set({ label })} /></Field>
      {identity ? <Field label={tr('Tożsamość')}><IdentityChip identity={identity} onDetach={() => set({ identityId: undefined })} /></Field> : (
        <FormRow>
          <UsernameField value={draft.username} onChange={(username) => set({ username })} onPick={pickIdentity} identities={identities} error={error('username')} />
          <PasswordField value={secret.password} onChange={(password) => onSecret({ ...secret, password })}
            isSaved={!!host && !secret.clearPassword && !!vault?.savedPasswords.includes(host.id)} isLocked={!!host && !secret.clearPassword && !!vault?.lockedPasswords.includes(host.id)} />
        </FormRow>
      )}
      <FormMore testId="ssh-form-more" changed={isSeldomUsed(draft, !!identity)} invalid={!!errors.startupCommand || !!errors.sftpCommand}>
        {!identity && <KeyField keyId={draft.keyId} onChange={(keyId) => set({ keyId })} />}
        <FormRow narrowLast>
          <Field label={tr('Grupa')}>
            <Input testId="ssh-field-group" data-field="group" list={groupsId} value={draft.group} maxLength={60} onChange={(group) => set({ group })} />
            <datalist id={groupsId}>{groups.map((g) => <option key={g} value={g} />)}</datalist>
          </Field>
          <div className="ui-field"><span className="ui-field__label" aria-hidden="true">{tr('Kolor')}</span>
            <ColorPicker value={draft.color ?? PALETTE_START} label={tr('Kolor')} swatch={<Icon name="server" />} swatchClassName={`ssh-icon-tile${draft.color ? '' : ' uncolored'}`}
              onChange={(color) => set({ color })} onClear={draft.color ? () => set({ color: undefined }) : undefined} />
          </div>
        </FormRow>
        <Field label={tr('Tagi')} htmlFor={`${groupsId}-tags`}>
          <div className="ssh-tags">
            {draft.tags.map((t) => <Chip key={t} data-tag={t} onRemove={() => set({ tags: draft.tags.filter((x) => x !== t) })}>{t}</Chip>)}
            <input id={`${groupsId}-tags`} value={tag} maxLength={24} onChange={(e) => onEdit({ draft, tag: e.target.value })} onBlur={addTag}
              onKeyDown={(e) => { if ((e.key === 'Enter' && tag && !e.ctrlKey && !e.metaKey) || e.key === ',') { e.preventDefault(); addTag(); } }} />
          </div>
        </Field>
        <Field label={tr('Polecenie startowe')} error={error('startupCommand')}>
          <Textarea className="ssh-mono-input" data-field="startupCommand" rows={2} value={draft.startupCommand} spellCheck={false} onChange={(startupCommand) => set({ startupCommand })} />
        </Field>
        <SshThemeSelect value={draft.theme} onChange={(theme) => set({ theme })} />
        {toggle('reconnectOnStart', tr('Łącz ponownie po uruchomieniu aplikacji'))}
        {toggle('sftpSudo', tr('Uruchamiaj SFTP przez sudo'))}
        {draft.sftpSudo && (
          <Field label={tr('Polecenie serwera SFTP')} error={error('sftpCommand')}>
            <Input className="ssh-mono-input" data-field="sftpCommand" value={draft.sftpCommand ?? ''} maxLength={512} placeholder="sudo -n /usr/lib/openssh/sftp-server" onChange={(sftpCommand) => set({ sftpCommand })} />
          </Field>
        )}
      </FormMore>
    </DetailForm>
  );
}

/** A saved host in the right panel. */
export function HostDetail() {
  const { tr } = useI18n();
  const open = useSshDetail((st) => (st.open?.kind === 'sshHost' ? st.open : null));
  const host = useStore((st) => st.s.sshHosts.find((h) => h.id === open?.id));
  const isPasswordSaved = useSshStore((st) => !!host && !!(st.vault?.savedPasswords.includes(host.id) || st.vault?.lockedPasswords.includes(host.id)));
  const [secret, setSecret] = useState(NO_SECRET);
  const isShown = useDetailShown();
  useClearWhenHidden(isShown, () => setSecret((now) => (now.password ? { ...now, password: '' } : now)));
  // Another host in the same panel: nothing of the one before.
  useEffect(() => () => setSecret(NO_SECRET), [open?.id]);
  const hasSecret = secret.password !== '' || secret.clearPassword;
  useEffect(() => { changeSshDetail({ hasSecret }); return () => changeSshDetail({ hasSecret: false }); }, [hasSecret]);
  // Deleted, here or in another window: nothing is left to save.
  useEffect(() => { if (open && !host) finishSshDetail(open.id); }, [open, host]);
  if (!open || !host) return null;
  const edit = (open.draft as HostEdit | null) ?? { draft: hostToDraft(host), tag: '' };
  // Without a change there is nothing to save: the filled button connects.
  const isDirty = open.draft !== null || hasSecret;
  const onSaved = (id: string, isConnecting: boolean): void => {
    finishSshDetail(id);
    // The cell asks for the host key and the password: it is in front.
    if (isConnecting) void openHostInCell(id, 'cell');
  };
  const files = async (): Promise<void> => { if (await closeDetail()) openSftp({ hostId: host.id }); };
  return (
    <>
      <RightHead remark="SSH" more={[
        { id: 'duplicate', label: tr('Duplikuj'), onSelect: () => update((s) => duplicateSshHost(s, host.id)) },
        { id: 'copy-address', label: tr('Kopiuj adres'), onSelect: () => window.mc.clipboardWrite(userAtEndpoint(host)) },
        ...(isPasswordSaved && !secret.clearPassword && !host.identityId ? [{ id: 'clear-password', label: tr('Usuń zapisane hasło'), onSelect: () => setSecret({ password: '', clearPassword: true }) }] : []),
        { separator: true },
        { id: 'remove', label: tr('Usuń host'), danger: true, onSelect: () => void confirmRemoveSshHost(host.id) },
      ]} />
      <div data-testid="ssh-detail" className="ssh-detail">
        <HostForm key={host.id} host={host} edit={edit} secret={secret} onSecret={setSecret} submit={isDirty ? 'save' : 'connect'} submitLabel={isDirty ? tr('Zapisz') : tr('Połącz')} onSaved={onSaved}
          onEdit={(next) => changeSshDetail({ draft: hostFormDirty(host, next.draft, { tag: next.tag, password: '' }) ? next : null })}
          secondary={(save, isBusy) => <>
            <Button variant="ghost" testId="ssh-editor-files" disabled={isBusy} onClick={() => void files()}>{tr('Pliki')}</Button>
            {isDirty && <Button testId="ssh-editor-connect" disabled={isBusy} onClick={() => save(true)}>{tr('Połącz')}</Button>}
          </>} />
      </div>
    </>
  );
}

/** The tab of a new host. "Połącz" stores it and connects a cell of the grid to it. */
export function NewHost() {
  const { tr } = useI18n();
  const [edit, setEdit] = useState<HostEdit>(() => ({ draft: hostToDraft(undefined), tag: '' }));
  const [secret, setSecret] = useState(NO_SECRET);
  useClearWhenHidden(useFormShown('sshHost'), () => setSecret(NO_SECRET));
  const isDirty = hostFormDirty(undefined, edit.draft, { tag: edit.tag, password: secret.password });
  useEffect(() => setFormDirty('sshHost', isDirty), [isDirty]);
  const onSaved = (id: string, isConnecting: boolean): void => {
    dropForm('sshHost');
    if (isConnecting) void openHostInCell(id, 'cell');
    else { openSshPanel('hosts'); revealInSshPanel(`host:${id}`); }
  };
  return (
    <HostForm edit={edit} secret={secret} onEdit={setEdit} onSecret={setSecret} submit="connect" submitLabel={tr('Połącz')} onSaved={onSaved}
      secondary={(save, isBusy) => <Button testId="ssh-editor-save" disabled={isBusy} onClick={() => save(false)}>{tr('Zapisz')}</Button>} />
  );
}
