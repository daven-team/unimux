import { useI18n } from '../../i18n';
import { toast } from '../../store';
import { IconButton } from '../../ui';

/** The public half of a key, whole, with its copy button. */
export function PublicKey({ text }: { text: string }) {
  const { tr } = useI18n();
  const copy = (): void => { window.mc.clipboardWrite(text); toast(tr('Skopiowano klucz publiczny')); };
  return (
    <div className="ui-field">
      <div className="ssh-public-head"><span className="ui-field__label">{tr('Klucz publiczny')}</span><IconButton icon="copy" size="sm" testId="ssh-copy-public" label={tr('Kopiuj klucz publiczny')} onClick={copy} /></div>
      <pre data-testid="ssh-public-key" className="ssh-public">{text}</pre>
    </div>
  );
}
