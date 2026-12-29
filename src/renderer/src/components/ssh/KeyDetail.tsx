// One key of the vault in the right panel (spec 7.4, 10.2, D6, D9). Public parts are shown and copied. The private key goes to a
// file through main, or is shown after an explicit, confirmed "Pokaż klucz prywatny" (0.9.2): the text lives only in the state
// of PrivateKey and is dropped on "Ukryj klucz", when the panel is out of sight or closes, on another key and after 2 minutes.
// "Zastąp klucz prywatny" sends a pasted key to main, which parses and stores it; the form is cleared on submit.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { MessageKey } from '../../../../shared/i18n';
import { draftErrorKey, formDirty, READ_ONLY_VAULT_HINT, hostsUsingKey, replaceKeyErrorKey, type KeyError, type SshKeyInfo } from '../../../../shared/ssh';
import { identitiesUsingKey, removeKeyQuestion } from '../../../../shared/sshIdentity';
import { useI18n } from '../../i18n';
import { RightHead } from '../../shell/RightHead';
import { changeSshDetail, finishSshDetail, openDetailOf, retitleSshDetail, useSshDetail } from '../../sshDetails';
import { useSshStore } from '../../sshStore';
import { askChoice, toast, useStore } from '../../store';
import { CopyButton } from '../CopyButton';
import { Button, Callout, Checkbox, CodeBox, Field, Input, Textarea } from '../../ui';
import { DetailForm, FormMore } from '../../ui/DetailForm';
import { Facts } from '../../ui/Facts';
import { Problem } from '../../ui/Problem';
import { keyName } from './keyType';
import { useClearWhenHidden, useDetailShown, useSecretReport } from './paneVisibility';
import { PublicKey } from './PublicKey';
import { UsedBy } from './UsedBy';
import './ssh.css';
import './sshForms.css';

/** How long a revealed private key stays on screen. */
export const REVEAL_MS = 2 * 60_000;

/** What is typed and no secret: the panel may be put away while it waits. */
interface KeyDraft { label: string; certificate: string }
/** What the form in the panel holds that must not be left lying: a passphrase, a pasted key. */
type ReportSecret = (name: string, isTyped: boolean) => void;

/** A failed change of a stored key is a write failure, not a failed generation. */
const changeErrorKey = (error: KeyError): MessageKey | null => (error === 'failed' ? 'Nie udało się zapisać zmian' : draftErrorKey(error));

/** A field with a button of its own: Enter presses that one, not the one of the form. */
const onEnter = (run: () => void) => (e: KeyboardEvent): void => { if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); run(); } };

export function KeyDetail() {
  const open = useSshDetail((st) => (st.open?.kind === 'sshKey' ? st.open : null));
  const keyInfo = useSshStore((st) => st.vault?.keys.find((k) => k.id === open?.id));
  // Deleted, here or in another window. A vault that is not here yet is no deleted key.
  const isGone = useSshStore((st) => st.vault !== null) && !keyInfo;
  useEffect(() => { if (open && isGone) finishSshDetail(open.id); }, [open, isGone]);
  if (!open || !keyInfo) return null;
  return <KeyBody key={keyInfo.id} keyInfo={keyInfo} draft={(open.draft as KeyDraft | null) ?? { label: keyInfo.label, certificate: '' }} />;
}

function KeyBody({ keyInfo, draft }: { keyInfo: SshKeyInfo; draft: KeyDraft }) {
  const { tr } = useI18n();
  const readOnly = useSshStore((st) => !!st.vault?.readOnly);
  const allHosts = useStore((st) => st.s.sshHosts);
  const identities = useStore((st) => st.s.sshIdentities);
  // Hosts that sign in with this key directly or through their identity.
  const hosts = useMemo(() => hostsUsingKey(allHosts, keyInfo.id, identities), [allHosts, keyInfo.id, identities]);
  // Identities that carry this key (also the ones no host uses yet): deleting the key takes it from them.
  const keyIdentities = useMemo(() => identitiesUsingKey(identities, keyInfo.id).sort((a, b) => a.label.localeCompare(b.label)), [identities, keyInfo.id]);
  const latest = useRef(draft);
  latest.current = draft;
  const isShown = useDetailShown();
  const [problem, setProblem] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [isReplacing, setReplacing] = useState(false);
  useClearWhenHidden(isShown, () => setPassphrase(''));
  const [secrets, setSecrets] = useState<Readonly<Record<string, boolean>>>({});
  const report: ReportSecret = (name, isTyped) => setSecrets((now) => (now[name] === isTyped ? now : { ...now, [name]: isTyped }));
  const hasSecret = passphrase !== '' || Object.values(secrets).includes(true);
  const target = { kind: 'sshKey', id: keyInfo.id } as const;
  useSecretReport('sshKey', keyInfo.id, hasSecret);
  /** The name on its way to the vault: it is no change that waits any more. */
  const [saving, setSaving] = useState<string | null>(null);
  const set = (patch: Partial<KeyDraft>): void => {
    const next = { ...latest.current, ...patch };
    changeSshDetail(target, { draft: next.label.trim() !== keyInfo.label || next.certificate.trim() ? next : null });
  };
  // A rename elsewhere shows up in the field, unless something else was typed there.
  const stored = useRef(keyInfo.label);
  useEffect(() => {
    if (stored.current === keyInfo.label) return;
    if (latest.current.label === stored.current) set({ label: keyInfo.label });
    stored.current = keyInfo.label;
    retitleSshDetail();
  }, [keyInfo.label]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = async (request: Promise<{ ok: true } | { ok: false; error: KeyError }>): Promise<boolean> => {
    const r = await request;
    const message = r.ok ? null : changeErrorKey(r.error);
    setProblem(message ? tr(message) : null);
    return r.ok;
  };
  const typedName = draft.label.trim();
  const isRenamed = typedName !== '' && typedName !== keyInfo.label;
  const save = async (): Promise<void> => {
    if (!isRenamed || saving !== null) return;
    setSaving(typedName);
    set({ label: keyInfo.label });
    const r = await window.mc.ssh.updateKey({ id: keyInfo.id, label: typedName });
    setSaving(null);
    const message = r.ok ? null : changeErrorKey(r.error);
    const open = openDetailOf(target);
    if (!open) { if (message) toast(`${typedName}: ${tr(message)}`, 'error'); return; }
    setProblem(message ? tr(message) : null);
    if (!r.ok) { set({ label: typedName }); return; }
    // A certificate or a passphrase still waits for its own button.
    if (open.draft === null && !open.hasSecret) finishSshDetail(keyInfo.id);
    else if (open.draft !== null) changeSshDetail(target, { draft: { ...latest.current, label: typedName } });
  };
  const saveCertificate = async (): Promise<void> => {
    if (await change(window.mc.ssh.updateKey({ id: keyInfo.id, certificate: draft.certificate.trim() }))) set({ certificate: '' });
  };
  const savePassphrase = (): void => {
    if (!passphrase || keyInfo.locked) return;
    setPassphrase('');
    void change(window.mc.ssh.updateKey({ id: keyInfo.id, passphrase: { save: passphrase } }));
  };
  const exportKey = async (): Promise<void> => {
    const r = await window.mc.ssh.exportPrivateKey(keyInfo.id);
    if (r.ok || r.error === 'cancelled') { setProblem(null); return; }
    setProblem(tr(r.error === 'locked' ? 'Nie można odczytać klucza na tym komputerze' : r.error === 'notFound' ? 'Klucz przypisany do hosta nie istnieje' : 'Nie udało się zapisać pliku'));
  };
  const remove = async (): Promise<void> => {
    const question = removeKeyQuestion(keyInfo.label, hosts.length, keyIdentities.length);
    if (await askChoice(tr(question.key, question.params), '', [{ label: tr('Usuń klucz'), value: 'yes', danger: true }]) !== 'yes') return;
    if ((await window.mc.ssh.removeKey(keyInfo.id)).ok) finishSshDetail(keyInfo.id);
    else setProblem(tr('Nie udało się zapisać zmian'));
  };
  return (
    <>
      <RightHead remark={tr('Klucz')} more={[
        { id: 'export', label: tr('Zapisz klucz prywatny do pliku...'), disabled: keyInfo.locked, onSelect: () => void exportKey() },
        ...(readOnly ? [] : [
          { id: 'replace', label: tr('Zastąp klucz prywatny'), onSelect: () => setReplacing(true) },
          { separator: true } as const,
          { id: 'remove', label: tr('Usuń klucz'), danger: true, onSelect: () => void remove() },
        ]),
      ]} />
      <div data-testid="ssh-detail" className="ssh-detail">
        <DetailForm key={keyInfo.id} testId="ssh-editor" submitTestId="ssh-editor-save" submitLabel={tr('Zapisz')} disabled={readOnly || !isRenamed} busy={saving !== null} onSubmit={() => void save()}
          problem={problem && <Problem testId="ssh-key-problem">{problem}</Problem>}>
          {readOnly && <Callout tone="warning" testId="ssh-banner-warn">{tr(READ_ONLY_VAULT_HINT)}</Callout>}
          {keyInfo.locked && <Problem testId="ssh-key-locked">{tr('Nie można odczytać tego sekretu na tym komputerze. Usuń go i dodaj ponownie.')}</Problem>}
          {keyInfo.ephemeral && <Callout tone="info">{tr('Tylko do zakończenia unimux')}</Callout>}
          <Field label={tr('Nazwa')}>
            <Input data-field="keyLabel" value={saving ?? draft.label} maxLength={80} disabled={readOnly} onChange={(label) => { if (saving === null) set({ label }); }} />
          </Field>
          <Facts testId="ssh-facts" items={[
            { label: tr('Typ'), value: keyName(keyInfo.type) },
            { label: tr('Rozmiar'), value: keyInfo.bits },
            { label: tr('Odcisk'), value: <code data-testid="ssh-fingerprint" className="ssh-fingerprint">{keyInfo.fingerprint}</code> },
            { label: tr('Komentarz'), value: keyInfo.comment },
          ]} />
          <PublicKey text={keyInfo.publicKey} />
          <PrivateKey keyInfo={keyInfo} readOnly={readOnly} isShown={isShown} isReplacing={isReplacing} onReplacing={setReplacing} onSecret={report} />
          <UsedBy title={tr('Hosty używające klucza')} kind="sshHost" things={hosts} />
          <UsedBy title={tr('Tożsamości używające klucza')} kind="sshIdentity" things={keyIdentities} />
          {(!readOnly || keyInfo.certificate) && (
            <FormMore testId="ssh-form-more" changed={!!keyInfo.certificate || draft.certificate !== ''}>
              {keyInfo.certificate && <Callout tone="warning">{tr('Certyfikat jest zapisany, ale logowanie certyfikatem nie jest jeszcze obsługiwane')}</Callout>}
              {keyInfo.certificate && <CodeBox testId="ssh-certificate" className="ssh-public" label={tr('Certyfikat')}>{keyInfo.certificate}</CodeBox>}
              {!readOnly && <>
                <Field label={tr('Certyfikat')}><Textarea className="ssh-mono-input" data-field="certificate" rows={2} value={draft.certificate} spellCheck={false} onChange={(certificate) => set({ certificate })} /></Field>
                <div className="ssh-buttons">
                  <Button disabled={!draft.certificate.trim()} onClick={() => void saveCertificate()}>{tr(keyInfo.certificate ? 'Zastąp certyfikat' : 'Dodaj certyfikat')}</Button>
                  {keyInfo.certificate && <Button onClick={() => void change(window.mc.ssh.updateKey({ id: keyInfo.id, certificate: null }))}>{tr('Usuń certyfikat')}</Button>}
                </div>
              </>}
              {keyInfo.encrypted && !readOnly && (keyInfo.passphraseSaved
                ? <div className="ssh-buttons"><Button onClick={() => void change(window.mc.ssh.updateKey({ id: keyInfo.id, passphrase: { forget: true } }))}>{tr('Usuń zapisane hasło klucza')}</Button></div>
                : <>
                  <Field label={tr('Hasło klucza')}><Input type="password" autoComplete="off" data-field="keyPassphrase" value={passphrase} maxLength={1024} onChange={setPassphrase} onKeyDown={onEnter(savePassphrase)} /></Field>
                  <div className="ssh-buttons"><Button disabled={!passphrase || keyInfo.locked} onClick={savePassphrase}>{tr('Zapisz hasło klucza')}</Button></div>
                </>)}
            </FormMore>
          )}
        </DetailForm>
      </div>
    </>
  );
}

/** The private half: show it (after a confirmation), copy, hide, replace. */
function PrivateKey({ keyInfo, readOnly, isShown, isReplacing, onReplacing, onSecret }: {
  keyInfo: SshKeyInfo; readOnly: boolean; isShown: boolean; isReplacing: boolean; onReplacing: (isReplacing: boolean) => void; onSecret: ReportSecret;
}) {
  const { tr } = useI18n();
  /** Whether this key is still on the screen when an answer comes. */
  const isHere = useRef(isShown);
  isHere.current = isShown;
  useEffect(() => () => { isHere.current = false; }, []);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [savePassphrase, setSavePassphrase] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; warn: boolean } | null>(null);
  useClearWhenHidden(isShown, () => { setRevealed(null); setText(''); setPassphrase(''); });
  const isTyped = formDirty([text, passphrase]);
  useEffect(() => { onSecret('replacement', isTyped); }, [isTyped]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (revealed === null) return;
    const timer = setTimeout(() => setRevealed(null), REVEAL_MS);
    return () => clearTimeout(timer);
  }, [revealed]);
  const box = useRef<HTMLDivElement>(null);
  // Asked for in the head of the panel, or grown by a text: it comes into view.
  const isLong = revealed !== null || isReplacing;
  useEffect(() => { if (isLong) box.current?.scrollIntoView?.({ block: 'nearest' }); }, [isLong]);
  useEffect(() => { if (isReplacing) { setNotice(null); box.current?.querySelector<HTMLElement>('[data-field="replacement"]')?.focus({ preventScroll: true }); } }, [isReplacing]);

  const reveal = async (): Promise<void> => {
    const choice = await askChoice(tr('Pokazać klucz prywatny?'), tr('Klucz prywatny pojawi się na ekranie. Każdy, kto go zobaczy albo skopiuje, może się nim logować na serwery, które mu ufają.'),
      [{ label: tr('Pokaż'), value: 'yes', primary: true }]);
    if (choice !== 'yes') return;
    const r = await window.mc.ssh.revealPrivateKey(keyInfo.id);
    // The panel is out of sight or shows another key since: the text is not shown there.
    if (!isHere.current) return;
    if (r.ok) { setProblem(null); setRevealed(r.privateKey); }
    else setProblem(tr(r.error === 'locked' ? 'Nie można odczytać klucza na tym komputerze' : 'Klucz przypisany do hosta nie istnieje'));
  };
  const copy = async (): Promise<boolean> => {
    const isDone = revealed !== null && await window.mc.clipboardWriteSecret(revealed).catch(() => false);
    if (!isDone) toast(tr('Nie udało się skopiować klucza prywatnego'), 'error');
    return isDone;
  };
  const cancelReplace = (): void => { onReplacing(false); setText(''); setPassphrase(''); setSavePassphrase(false); };
  const replace = async (): Promise<void> => {
    if (!text.trim() || isBusy) return;
    const choice = await askChoice(tr('Zastąpić klucz prywatny {name}?', { name: keyInfo.label }), tr('Obecny klucz prywatny zostanie usunięty z sejfu. Nazwa i hosty, które go używają, zostają.'),
      [{ label: tr('Zastąp klucz'), value: 'yes', danger: true }]);
    if (choice !== 'yes') return;
    const privateKey = text, typed = passphrase;
    setText('');
    setPassphrase('');
    setBusy(true);
    const r = await window.mc.ssh.replacePrivateKey({ id: keyInfo.id, privateKey, ...(typed ? { passphrase: typed } : {}), savePassphrase: !!typed && savePassphrase });
    setBusy(false);
    if (!r.ok) { setNotice(null); setProblem(tr(replaceKeyErrorKey(r.error))); return; }
    setProblem(null);
    setRevealed(null);
    onReplacing(false);
    setSavePassphrase(false);
    const replaced = r.publicKeyChanged
      ? tr('Zastąpiono klucz prywatny. Klucz publiczny jest inny: dodaj go do authorized_keys na serwerach, które używają tego klucza.')
      : tr('Zastąpiono klucz prywatny. Klucz publiczny się nie zmienił.');
    setNotice({ text: r.certificateRemoved ? `${replaced} ${tr('Zapisany certyfikat usunięto, bo należał do poprzedniego klucza.')}` : replaced, warn: r.publicKeyChanged });
  };

  return (
    <div ref={box} className="ssh-private" role="group" aria-label={tr('Klucz prywatny')}>
      {isReplacing && !readOnly ? (
        <div data-testid="ssh-replace-form" className="ssh-private-form">
          <Field label={tr('Nowy klucz prywatny')}><Textarea className="ssh-mono-input" data-field="replacement" rows={6} spellCheck={false} autoComplete="off" value={text} onChange={setText} /></Field>
          <Field label={tr('Hasło klucza (jeśli jest zaszyfrowany)')}>
            <Input type="password" autoComplete="off" data-field="replacementPassphrase" value={passphrase} maxLength={1024} onChange={setPassphrase} onKeyDown={onEnter(() => void replace())} />
          </Field>
          <Checkbox checked={savePassphrase} disabled={!passphrase} onChange={setSavePassphrase} label={tr('Zapisz hasło klucza')} />
          <div className="ssh-buttons">
            <Button onClick={cancelReplace}>{tr('Anuluj')}</Button>
            <Button testId="ssh-editor-primary" disabled={!text.trim() || isBusy} onClick={() => void replace()}>{tr('Zastąp klucz prywatny')}</Button>
          </div>
        </div>
      ) : revealed === null ? (
        <Button testId="ssh-reveal" icon="key" disabled={keyInfo.locked} onClick={() => void reveal()}>{tr('Pokaż klucz prywatny')}</Button>
      ) : (
        <div className="ui-field">
          <span className="ui-field__label" aria-hidden="true">{tr('Klucz prywatny')}</span>
          <Textarea testId="ssh-private-text" className="ssh-mono-input ssh-private-text" readOnly rows={8} wrap="off" autoComplete="off" value={revealed} onChange={() => {}} aria-label={tr('Klucz prywatny')} />
          {keyInfo.encrypted && <span className="ui-field__hint">{tr('Klucz jest chroniony hasłem, więc pokazany tekst jest zaszyfrowany.')}</span>}
          <span className="ui-field__hint">{tr('Klucz zniknie z ekranu po 2 minutach, a skopiowany klucz zniknie ze schowka po minucie.')}</span>
          <div className="ssh-buttons">
            <Button testId="ssh-hide" onClick={() => setRevealed(null)}>{tr('Ukryj klucz')}</Button>
            <CopyButton text={copy} />
          </div>
        </div>
      )}
      {notice && <div role="status"><Callout tone={notice.warn ? 'warning' : 'ok'} testId={notice.warn ? 'ssh-banner-warn' : 'ssh-replaced'}>{notice.text}</Callout></div>}
      {problem && <Problem testId="ssh-private-problem">{problem}</Problem>}
    </div>
  );
}
