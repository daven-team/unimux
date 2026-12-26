import { useI18n } from '../../i18n';
import { IconButton } from '../../ui';
import { CopiedStatus, useCopied } from '../CopyButton';

/** The public half of a key, whole, with its copy button. */
export function PublicKey({ text }: { text: string }) {
  const { tr } = useI18n();
  const [isCopied, noteCopied] = useCopied();
  const copy = (): void => { window.mc.clipboardWrite(text); noteCopied(); };
  return (
    <div className="ui-field">
      <div className="ssh-public-head"><span className="ui-field__label">{tr('Klucz publiczny')}</span><IconButton icon={isCopied ? 'check' : 'copy'} size="sm" testId="ssh-copy-public" label={tr(isCopied ? 'Skopiowano' : 'Kopiuj klucz publiczny')} onClick={copy} /><CopiedStatus isCopied={isCopied} /></div>
      <pre data-testid="ssh-public-key" className="ssh-public">{text}</pre>
    </div>
  );
}
