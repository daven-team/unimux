// The consent to a script an agent wrote (1.3.0, plan 11): the exact command, the program behind it and the contents of its
// files, in full after a change too (only the hash of what was allowed before is kept). It pops up on its own while the user
// may be typing elsewhere, so Deny has the focus and only the buttons answer.
import { useEffect, useMemo, useState } from 'react';
import { intervalText, type ConsentFile } from '../../../shared/dashboard';
import { formatBytes } from '../../../shared/sftpView';
import { useI18n } from '../i18n';
import { Button, Callout, Dialog, Icon, Tabs } from '../ui';
import type { ConsentQuestion } from './consentQueue';
import './dashboard.css';

/**
 * Characters that show nothing or reorder the text around them, as their code: a script must not look different from what
 * runs. The ignorable ones are not only format characters: U+3164 is a valid name in JavaScript, and the Braille blank
 * (U+2800) is in no such class. Line ends and tabs stay (a carriage return alone ends a line for JavaScript, but not on the screen).
 */
export function visibleText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu, (c) => (c === '\n' || c === '\t' ? c : `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`));
}

/** The command on one line; an argument with a space, a quote or nothing in it is quoted, so each one can be told apart. */
export const commandText = (argv: readonly string[]): string =>
  argv.map((arg) => visibleText(arg === '' || /[\s"]/.test(arg) ? JSON.stringify(arg) : arg)).join(' ');

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

function FileText({ file }: { file: ConsentFile }) {
  const { tr } = useI18n();
  // Two text nodes: a long file must not become an element for each line.
  const [text, numbers] = useMemo(() => {
    const shown = visibleText(file.text).replace(/\n$/, '');
    return [shown, Array.from({ length: shown.split('\n').length }, (_, i) => i + 1).join('\n')];
  }, [file.text]);
  return (
    <div className="dash-code" role="group" aria-label={file.path} tabIndex={0}>
      <pre className="dash-code-lines" aria-hidden="true">{numbers}</pre>
      <pre className="dash-code-text" data-testid="consent-file-text">{text || tr('Pusty plik')}</pre>
    </div>
  );
}

function ScriptFiles({ files }: { files: readonly ConsentFile[] }) {
  const { tr, language } = useI18n();
  const [path, setPath] = useState(files[0].path);
  const file = files.find((f) => f.path === path) ?? files[0];
  const size = formatBytes(file.bytes, language);
  const shown = formatBytes(new TextEncoder().encode(file.text).length, language);
  return (
    <div className="dash-file">
      {files.length > 1 && (
        <Tabs className="dash-file-tabs" ariaLabel={tr('Pliki skryptu')} value={file.path} onChange={setPath}
          tabs={files.map((f) => ({ id: f.path, label: visibleText(fileName(f.path)), badge: f.truncated || f.binary ? <Icon name="warning" size={12} /> : undefined }))} />
      )}
      <div className="dash-file-head">
        <Icon name="file" size={12} />
        <span className="dash-file-path">{visibleText(file.path)}</span>
        <span className="dash-file-size">{size}</span>
      </div>
      {file.binary && <p className="dash-file-note">{tr('Plik binarny, treść nie jest pokazana.')}</p>}
      {file.truncated && !file.binary && <p className="dash-file-note">{tr('Plik jest za duży, by pokazać go w całości (pokazano {shown} z {size}).', { shown, size })}</p>}
      {!file.binary && <FileText key={file.path} file={file} />}
    </div>
  );
}

/** How long a question is on the screen before it can be allowed. */
export const ALLOW_DELAY_MS = 700;

/**
 * Allow waits a moment after its question shows up: the next question, or a new version of the same script, takes the place
 * of the one before under the pointer, and a click meant for that one must not allow what nobody has seen.
 */
function AllowButton({ onAllow }: { onAllow: () => void }) {
  const { tr } = useI18n();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), ALLOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return <Button testId="consent-allow" variant="primary" disabled={!ready} onClick={onAllow}>{tr('Zezwól')}</Button>;
}

export type ConsentDialogProps = {
  request: ConsentQuestion;
  /** How many more questions wait behind this one. */
  waiting?: number;
  onAnswer: (allow: boolean) => void;
};

export function ConsentDialog({ request, waiting = 0, onAnswer }: ConsentDialogProps) {
  const { tr, language } = useI18n();
  const { everySeconds, files } = request;
  const [owner, cardTitle] = [visibleText(request.ownerLabel), visibleText(request.cardTitle ?? '')];
  const changed = request.reason === 'changed';
  const deny = () => onAnswer(false);
  return (
    <Dialog
      open
      onClose={deny}
      dismissable={false}
      title={changed && cardTitle ? tr('Skrypt karty "{title}" się zmienił', { title: cardTitle }) : tr('Zgoda na skrypt odświeżania')}
      testId="consent-dialog"
      size="lg"
      className="dash-consent-dialog"
      onKeyDown={(e) => e.stopPropagation()}
      footer={<>
        {/* Keyed: the next question gets the focus on Deny and the wait before Allow again. */}
        <Button key={`deny-${request.id}`} testId="consent-deny" autoFocus onClick={deny}>{tr('Odmów')}</Button>
        <AllowButton key={`allow-${request.id}`} onAllow={() => onAnswer(true)} />
      </>}
    >
      <div key={request.id} className="dash-consent">
        {changed && <Callout tone="warning">{tr('Treść różni się od tej, na którą się zgodzono. Karta jest wstrzymana, dopóki nie zdecydujesz.')}</Callout>}
        <p className="dash-consent-lead">
          {cardTitle && everySeconds
            ? tr('{owner} chce odświeżać kartę "{title}" co {interval}', { owner, title: cardTitle, interval: intervalText(everySeconds, language) })
            : owner}
        </p>
        <dl className="dash-consent-facts">
          <dt>{tr('Polecenie')}</dt>
          <dd><code className="dash-consent-value" data-testid="consent-command">{commandText(request.argv)}</code></dd>
          <dt>{tr('Interpreter')}</dt>
          <dd><code className="dash-consent-value">{visibleText(request.interpreter)}</code></dd>
          <dt>{tr('Folder projektu')}</dt>
          <dd><code className="dash-consent-value">{visibleText(request.projectRoot)}</code></dd>
          {files.length > 0 && <>
            <dt>{tr('Pliki skryptu')}</dt>
            <dd><ScriptFiles files={files} /></dd>
          </>}
        </dl>
        <Callout tone="warning" title={tr('Skrypt działa z Twoimi pełnymi uprawnieniami. To nie jest piaskownica.')}>
          <p className="dash-consent-note">{tr('Odświeżanie nigdy nie wywołuje modelu.')}</p>
          <p className="dash-consent-note">{tr('Zgoda dotyczy dokładnie tej treści. Każda zmiana zapyta ponownie.')}</p>
        </Callout>
        {waiting > 0 && <p className="dash-consent-more">{tr('Jeszcze {count} w kolejce', { count: waiting })}</p>}
      </div>
    </Dialog>
  );
}
