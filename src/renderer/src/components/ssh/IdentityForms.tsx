// The form of an SSH identity: a name, a user name, an optional password (write-only, like a host's, D6) and an optional key.
// The hosts that use it sign in with these; main resolves them when they connect.
import { useEffect, useMemo, useState } from 'react';
import type { MessageKey } from '../../../../shared/i18n';
import { READ_ONLY_VAULT_HINT } from '../../../../shared/ssh';
import { hostsUsingIdentity, identityFormDirty, identityToDraft, removeSshIdentity, upsertSshIdentity, validateIdentityDraft, type SshIdentity, type SshIdentityDraft } from '../../../../shared/sshIdentity';
import { uid } from '../../../../shared/state';
import { useI18n } from '../../i18n';
import { dropForm, setFormDirty } from '../../shell/formStore';
import { RightHead } from '../../shell/RightHead';
import { openSshPanel } from '../../ssh';
import { changeSshDetail, finishSshDetail, useSshDetail } from '../../sshDetails';
import { useSshStore } from '../../sshStore';
import { askChoice, toast, update, useStore } from '../../store';
import { Field, Input } from '../../ui';
import { DetailForm, FormRow } from '../../ui/DetailForm';
import { KeyField, PasswordField } from './CredentialFields';
import { useClearWhenHidden, useDetailShown, useFormShown } from './paneVisibility';
import { revealInSshPanel } from './panelRows';
import { UsedBy } from './UsedBy';
import './ssh.css';
import './sshForms.css';

interface IdentitySecret { password: string; clearPassword: boolean }
const NO_SECRET: IdentitySecret = { password: '', clearPassword: false };

function IdentityForm({ identity, draft, secret, onDraft, onSecret, onSaved }: {
  /** The saved identity; absent for a new one. */
  identity?: SshIdentity;
  draft: SshIdentityDraft;
  secret: IdentitySecret;
  onDraft: (draft: SshIdentityDraft) => void;
  onSecret: (secret: IdentitySecret) => void;
  onSaved: (id: string) => void;
}) {
  const { tr } = useI18n();
  const hosts = useStore((st) => st.s.sshHosts);
  const using = useMemo(() => (identity ? hostsUsingIdentity(hosts, identity.id) : []), [hosts, identity]);
  const vault = useSshStore((st) => st.vault);
  const [error, setError] = useState<MessageKey | null>(null);
  const [isBusy, setBusy] = useState(false);
  const set = (patch: Partial<SshIdentityDraft>): void => onDraft({ ...draft, ...patch });
  const isKept = !!identity && !secret.clearPassword;

  const save = async (): Promise<void> => {
    if (isBusy) return;
    const r = validateIdentityDraft(draft);
    setError(r.ok ? null : r.errors.username ?? null);
    if (!r.ok) return;
    const { password, clearPassword } = secret;
    setBusy(true);
    onSecret(NO_SECRET);
    const now = Date.now();
    const id = identity?.id ?? uid();
    update((s) => upsertSshIdentity(s, { id, ...r.value, createdAt: identity?.createdAt ?? now, updatedAt: now }));
    try {
      // After the state edit (main handles both in order): main stores a password only for an identity it knows.
      if (password) {
        const result = await window.mc.ssh.setIdentityPassword(id, password);
        if (!result.ok) toast(tr(result.error === 'readOnly' ? READ_ONLY_VAULT_HINT : result.error === 'failed' ? 'Nie udało się zapisać zmian' : 'Nieprawidłowe dane'), 'error');
      } else if (clearPassword && !(await window.mc.ssh.clearIdentityPassword(id)).ok) toast(tr('Nie udało się zapisać zmian'), 'error');
    } finally { setBusy(false); }
    onSaved(id);
  };

  return (
    <DetailForm testId="ssh-editor" className={identity ? undefined : 'ssh-new'} aria-label={identity?.label ?? tr('Nowa tożsamość')} submitLabel={tr('Zapisz')} submitTestId="ssh-editor-save" busy={isBusy} onSubmit={() => void save()}>
      <Field label={tr('Nazwa')}><Input data-field="identityLabel" value={draft.label} maxLength={80} placeholder={draft.username.trim()} autoFocus={!identity} onChange={(label) => set({ label })} /></Field>
      <FormRow>
        <Field label={tr('Użytkownik')} error={error ? tr(error) : undefined}><Input data-field="identityUsername" value={draft.username} maxLength={64} autoComplete="off" onChange={(username) => set({ username })} /></Field>
        <PasswordField value={secret.password} onChange={(password) => onSecret({ ...secret, password })}
          isSaved={isKept && !!vault?.savedIdentityPasswords?.includes(identity.id)} isLocked={isKept && !!vault?.lockedIdentityPasswords?.includes(identity.id)} />
      </FormRow>
      <KeyField keyId={draft.keyId} onChange={(keyId) => set({ keyId })} />
      <UsedBy title={tr('Hosty używające tożsamości')} kind="sshHost" things={using} />
    </DetailForm>
  );
}

/** A saved identity in the right panel. */
export function IdentityDetail() {
  const { tr } = useI18n();
  const open = useSshDetail((st) => (st.open?.kind === 'sshIdentity' ? st.open : null));
  const identity = useStore((st) => st.s.sshIdentities.find((i) => i.id === open?.id));
  const isPasswordSaved = useSshStore((st) => !!identity && !!(st.vault?.savedIdentityPasswords?.includes(identity.id) || st.vault?.lockedIdentityPasswords?.includes(identity.id)));
  const [secret, setSecret] = useState(NO_SECRET);
  useClearWhenHidden(useDetailShown(), () => setSecret((now) => (now.password ? { ...now, password: '' } : now)));
  useEffect(() => () => setSecret(NO_SECRET), [open?.id]);
  const hasSecret = secret.password !== '' || secret.clearPassword;
  useEffect(() => { changeSshDetail({ hasSecret }); return () => changeSshDetail({ hasSecret: false }); }, [hasSecret]);
  useEffect(() => { if (open && !identity) finishSshDetail(open.id); }, [open, identity]);
  if (!open || !identity) return null;
  /** An identity in use asks with the number of its hosts; they keep the user name (and its key when they have none). */
  const remove = async (): Promise<void> => {
    const count = useStore.getState().s.sshHosts.filter((h) => h.identityId === identity.id).length;
    const title = count ? tr('Tożsamość jest używana przez {count} hostów. Usunąć ją?', { count }) : tr('Usunąć tożsamość {name}?', { name: identity.label });
    if (await askChoice(title, '', [{ label: tr('Usuń tożsamość'), value: 'yes', danger: true }]) === 'yes') update((s) => removeSshIdentity(s, identity.id));
  };
  return (
    <>
      <RightHead remark={tr('Tożsamość')} more={[
        ...(isPasswordSaved && !secret.clearPassword ? [{ id: 'clear-password', label: tr('Usuń zapisane hasło'), onSelect: () => setSecret({ password: '', clearPassword: true }) }] : []),
        { id: 'remove', label: tr('Usuń tożsamość'), danger: true, onSelect: () => void remove() },
      ]} />
      <div data-testid="ssh-detail" className="ssh-detail">
        <IdentityForm key={identity.id} identity={identity} draft={(open.draft as SshIdentityDraft | null) ?? identityToDraft(identity)} secret={secret} onSecret={setSecret} onSaved={finishSshDetail}
          onDraft={(draft) => changeSshDetail({ draft: identityFormDirty(identity, draft, { password: '', clearPassword: false }) ? draft : null })} />
      </div>
    </>
  );
}

/** The tab of a new identity. */
export function NewIdentity() {
  const [draft, setDraft] = useState(() => identityToDraft(undefined));
  const [secret, setSecret] = useState(NO_SECRET);
  useClearWhenHidden(useFormShown('sshIdentity'), () => setSecret(NO_SECRET));
  const isDirty = identityFormDirty(undefined, draft, secret);
  useEffect(() => setFormDirty('sshIdentity', isDirty), [isDirty]);
  const onSaved = (id: string): void => {
    dropForm('sshIdentity');
    openSshPanel('keys');
    revealInSshPanel(`identity:${id}`);
  };
  return <IdentityForm draft={draft} secret={secret} onDraft={setDraft} onSecret={setSecret} onSaved={onSaved} />;
}
