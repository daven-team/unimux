// A new key (spec 7.1, 7.2): generated, from a file (picker or drop) or pasted. What comes from outside is a draft held in main,
// which goes with this form unless it was stored. The pasted private text is cleared right after it was sent and when that way
// is left, passphrases when they are used, and all of them when the form is out of sight (D4).
import { useContext, useEffect, useRef, useState, type DragEvent } from 'react';
import type { NewFormKind } from '../../../../shared/rightPanel';
import { DEFAULT_KEY_BITS, draftErrorKey, formDirty, KEY_SIZES, READ_ONLY_VAULT_HINT, newKeyProblem, type DraftResult, type SshKeyInfo, type SshKeyType } from '../../../../shared/ssh';
import { useI18n } from '../../i18n';
import { NewFormContext } from '../../shell/formRegistry';
import { dropForm, openNewForm, setFormDirty, useForms } from '../../shell/formStore';
import { openSshPanel } from '../../ssh';
import { openSshDetail } from '../../sshDetails';
import { useSshStore } from '../../sshStore';
import { Button, Callout, Checkbox, Field, Input, SegmentedControl, Select, Textarea } from '../../ui';
import { DetailForm, FormMore, FormRow } from '../../ui/DetailForm';
import { Facts } from '../../ui/Facts';
import { Problem } from '../../ui/Problem';
import { keyName } from './keyType';
import { useClearWhenHidden, useFormShown } from './paneVisibility';
import { pickInSshPanel } from './panelRows';
import { PublicKey } from './PublicKey';
import './ssh.css';
import './sshForms.css';

type Way = 'generate' | 'file' | 'paste';
type Draft = Extract<DraftResult, { ok: true }>;

/** Who asked for the key: `form` is back in front once it is made, and `onMade` takes it (false: nobody is there any more). */
export interface NewKeyStart { form?: NewFormKind; onMade?: (keyId: string) => boolean }

export function NewKey() {
  const { tr } = useI18n();
  const start = useContext(NewFormContext)?.initial as NewKeyStart | undefined;
  const isForNow = useSshStore((st) => st.vault?.storage === 'unavailable');
  const readOnly = useSshStore((st) => !!st.vault?.readOnly);
  const [way, setWay] = useState<Way>('generate');
  const [type, setType] = useState<SshKeyType>('ed25519');
  const [bits, setBits] = useState(DEFAULT_KEY_BITS.ed25519);
  const [label, setLabel] = useState('');
  const [comment, setComment] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [repeat, setRepeat] = useState('');
  const [savePassphrase, setSavePassphrase] = useState(false);
  const [privateText, setPrivateText] = useState('');
  const [publicText, setPublicText] = useState('');
  const [certText, setCertText] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The name or the repeated passphrase is what is wrong: said under that field. */
  const [wrong, setWrong] = useState<{ field: 'label' | 'repeat'; text: string } | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [isOver, setOver] = useState(false);
  useClearWhenHidden(useFormShown('sshKey'), () => { setPassphrase(''); setRepeat(''); setPrivateText(''); });
  const isDirty = formDirty([label, comment, passphrase, repeat, privateText, publicText, certText, draft?.draftId]);
  useEffect(() => setFormDirty('sshKey', isDirty), [isDirty]);
  const held = useRef<string | null>(null);
  held.current = draft?.draftId ?? null;
  useEffect(() => () => { if (held.current) window.mc.ssh.discardDraft(held.current); }, []);

  const done = (keyId: string, made?: SshKeyInfo): void => {
    held.current = null;
    if (made) useSshStore.getState().addKey(made);
    dropForm('sshKey');
    const isBack = start?.form !== undefined && useForms.getState().open.some((f) => f.kind === start.form);
    if (isBack) openNewForm(start.form!);
    if (start?.onMade?.(keyId)) return;
    openSshPanel('keys');
    pickInSshPanel(`key:${keyId}`);
    void openSshDetail({ kind: 'sshKey', id: keyId });
  };
  const takeDraft = (r: DraftResult | { ok: false; error: 'cancelled' }): void => {
    if (!r.ok) { const key = draftErrorKey(r.error); setProblem(key ? tr(key) : null); return; }
    setProblem(null);
    setDraft(r);
    if (!label.trim()) setLabel(r.comment || tr('Klucz'));
  };
  const cancelDraft = (): void => {
    if (draft) window.mc.ssh.discardDraft(draft.draftId);
    setDraft(null); setPassphrase(''); setSavePassphrase(false); setProblem(null);
  };
  const generate = async (): Promise<void> => {
    const found = newKeyProblem({ label, passphrase, repeat });
    setWrong(found ? { field: found === 'Hasła się różnią' ? 'repeat' : 'label', text: tr(found) } : null);
    if (found) return;
    setBusy(true);
    setProblem(null);
    const value = passphrase;
    setPassphrase(''); setRepeat('');
    const r = await window.mc.ssh.generateKey({ label: label.trim(), type, bits: KEY_SIZES[type].length > 1 ? bits : undefined, comment: comment.trim() || undefined, passphrase: value || undefined, savePassphrase: !!value && savePassphrase });
    setBusy(false);
    if (r.ok) done(r.key.id, r.key); else setProblem(tr(draftErrorKey(r.error) ?? 'Nieznany błąd SSH'));
  };
  const pasteDraft = async (): Promise<void> => {
    const text = privateText;
    setPrivateText('');
    setBusy(true);
    takeDraft(await window.mc.ssh.draftFromText({ privateKey: text, publicKey: publicText.trim() || undefined, certificate: certText.trim() || undefined }));
    setBusy(false);
  };
  const fromFile = async (load: Promise<DraftResult | { ok: false; error: 'cancelled' }>): Promise<void> => {
    setBusy(true);
    takeDraft(await load);
    setBusy(false);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    setOver(false);
    const file = e.dataTransfer.files[0];
    const failed = (): void => setProblem(tr('Nie udało się odczytać pliku'));
    if (!file) return failed();
    void window.mc.pathsForFiles([file]).then(([path]) => {
      if (path) void fromFile(window.mc.ssh.draftFromFile(path));
      else failed();
    }, failed);
  };
  const unlock = async (): Promise<void> => {
    if (!draft || !passphrase) return;
    const value = passphrase;
    setPassphrase('');
    setBusy(true);
    const r = await window.mc.ssh.unlockDraft(draft.draftId, value);
    setBusy(false);
    if (r.ok) setSavePassphrase(false);
    takeDraft(r);
  };
  const commit = async (): Promise<void> => {
    if (!draft) return;
    if (draft.duplicateOf) { window.mc.ssh.discardDraft(draft.draftId); done(draft.duplicateOf); return; }
    setBusy(true);
    const r = await window.mc.ssh.commitDraft({ draftId: draft.draftId, label: label.trim() || tr('Klucz'), savePassphrase });
    setBusy(false);
    if (r.ok) done(r.key.id, r.key);
    else setProblem(tr(r.error === 'failed' ? 'Nie udało się zapisać zmian' : draftErrorKey(r.error) ?? 'Nieznany błąd SSH'));
  };

  if (readOnly) return <div data-testid="ssh-editor" className="ssh-new-locked"><Callout tone="warning" testId="ssh-banner-warn">{tr(READ_ONLY_VAULT_HINT)}</Callout></div>;

  const step = draft ? (draft.needsPassphrase ? 'unlock' : 'store') : way;
  const steps = {
    generate: { label: tr('Wygeneruj klucz'), run: generate, isReady: true },
    file: { label: tr('Wybierz plik...'), run: () => fromFile(window.mc.ssh.pickKeyFile()), isReady: true },
    paste: { label: tr('Dalej'), run: pasteDraft, isReady: privateText.trim() !== '' },
    unlock: { label: tr('Dalej'), run: unlock, isReady: passphrase !== '' },
    store: { label: tr('Zapisz'), run: commit, isReady: true },
  }[step];
  const nameField = <Field label={tr('Nazwa')} error={wrong?.field === 'label' ? wrong.text : undefined}><Input data-field="newKeyLabel" value={label} maxLength={80} autoFocus onChange={(next) => { setLabel(next); setWrong(null); }} /></Field>;
  return (
    <DetailForm testId="ssh-editor" className="ssh-new" aria-label={tr('Nowy klucz')} submitLabel={steps.label} submitTestId="ssh-editor-primary" busy={isBusy} disabled={!steps.isReady} onSubmit={() => void steps.run()}
      problem={problem && <Problem testId="ssh-key-problem">{problem}</Problem>}
      secondary={draft && <Button disabled={isBusy} onClick={cancelDraft}>{tr('Anuluj')}</Button>}>
      {isForNow && <Callout tone="warning" testId="ssh-banner-warn">{tr('Szyfrowanie systemowe jest niedostępne - klucze i hasła są trzymane tylko do zamknięcia aplikacji')}</Callout>}
      {!draft && (
        <SegmentedControl wrap testId="ssh-segmented" ariaLabel={tr('Nowy klucz')} value={way}
          options={[{ value: 'generate', label: tr('Wygeneruj klucz') }, { value: 'file', label: tr('Importuj z pliku') }, { value: 'paste', label: tr('Wklej klucz') }]}
          onChange={(next) => { if (isBusy) return; if (next !== 'paste') setPrivateText(''); setWay(next as Way); setProblem(null); setWrong(null); }} />
      )}
      {step === 'generate' && <>
        {nameField}
        <FormRow>
          <Field label={tr('Typ')} hint={type === 'mldsa44-ed25519' ? tr('Klucz post-kwantowy. Serwer musi mieć OpenSSH 10.6 lub nowszy.') : undefined}>
            <Select value={type} onChange={(e) => { const next = e.target.value as SshKeyType; setType(next); setBits(DEFAULT_KEY_BITS[next]); }}>
              <option value="ed25519">Ed25519</option><option value="ecdsa">ECDSA</option><option value="rsa">RSA</option>
              <option value="mldsa44-ed25519">ML-DSA-44 + Ed25519</option>
            </Select>
          </Field>
          {KEY_SIZES[type].length > 1 && <Field label={tr('Rozmiar')}>
            <Select value={bits} onChange={(e) => setBits(Number(e.target.value))}>
              {KEY_SIZES[type].map((b) => <option key={b} value={b}>{type === 'rsa' && b === 2048 ? `${b} (${tr('zgodność ze starszymi serwerami')})` : String(b)}</option>)}
            </Select>
          </Field>}
        </FormRow>
        <FormMore testId="ssh-form-more" changed={comment !== '' || passphrase !== '' || repeat !== ''} invalid={wrong?.field === 'repeat'}>
          <FormRow>
            <Field label={tr('Hasło klucza')}><Input type="password" autoComplete="off" data-field="newKeyPassphrase" value={passphrase} maxLength={1024} onChange={(next) => { setPassphrase(next); setWrong(null); }} /></Field>
            <Field label={tr('Powtórz hasło klucza')} error={wrong?.field === 'repeat' ? wrong.text : undefined}><Input type="password" autoComplete="off" data-field="newKeyRepeat" value={repeat} maxLength={1024} onChange={(next) => { setRepeat(next); setWrong(null); }} /></Field>
          </FormRow>
          <Checkbox checked={savePassphrase} disabled={!passphrase} onChange={setSavePassphrase} label={tr('Zapisz hasło klucza')} />
          <Field label={tr('Komentarz')}><Input value={comment} maxLength={200} placeholder="unimux@..." onChange={setComment} /></Field>
        </FormMore>
      </>}
      {step === 'file' && (
        <div data-testid="ssh-drop" className={`ssh-drop${isOver ? ' over' : ''}`}
          onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true); } }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
          onDrop={onDrop}>{tr('Upuść tutaj plik klucza prywatnego')}</div>
      )}
      {step === 'paste' && <>
        <Field label={tr('Klucz prywatny')}><Textarea className="ssh-mono-input" data-field="privateKey" rows={6} spellCheck={false} autoComplete="off" value={privateText} onChange={setPrivateText} /></Field>
        <FormMore testId="ssh-form-more" changed={publicText !== '' || certText !== ''}>
          <Field label={tr('Klucz publiczny')}><Textarea className="ssh-mono-input" rows={2} spellCheck={false} value={publicText} onChange={setPublicText} /></Field>
          <Field label={tr('Certyfikat')}><Textarea className="ssh-mono-input" rows={2} spellCheck={false} value={certText} onChange={setCertText} /></Field>
        </FormMore>
      </>}
      {step === 'unlock' && <Field label={tr('Hasło klucza')}><Input type="password" autoComplete="off" data-field="draftPassphrase" autoFocus value={passphrase} maxLength={1024} onChange={setPassphrase} /></Field>}
      {draft && step === 'store' && <>
        {draft.duplicateOf && <Callout tone="info">{tr('Ten klucz już jest w sejfie')}</Callout>}
        {draft.certificateWarning && <Callout tone="warning">{tr('Certyfikat jest zapisany, ale logowanie certyfikatem nie jest jeszcze obsługiwane')}</Callout>}
        {!draft.duplicateOf && nameField}
        <Facts testId="ssh-facts" items={[{ label: tr('Typ'), value: draft.type && keyName(draft.type) }, { label: tr('Rozmiar'), value: draft.bits }, { label: tr('Odcisk'), value: <code data-testid="ssh-fingerprint" className="ssh-fingerprint">{draft.fingerprint}</code> }]} />
        {draft.publicKey && <PublicKey text={draft.publicKey} />}
        {draft.encrypted && !draft.duplicateOf && <Checkbox checked={savePassphrase} onChange={setSavePassphrase} label={tr('Zapisz hasło klucza')} />}
      </>}
    </DetailForm>
  );
}
