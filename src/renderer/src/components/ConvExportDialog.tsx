// "Export the conversation to Markdown" (1.1.1): reads the conversation on the search thread, shows the start of the Markdown
// and saves it to a file, to the clipboard or as a note. Opened from a cell (menu, palette) or from the conversation search.
import { useEffect, useMemo, useState } from 'react';
import type { ConvExportData, ConvExportSource } from '../../../shared/convExport';
import { shownTitle } from '../agent/machineLine';
import { copyExport, renderExport, saveExportAsNote, saveExportToFile } from '../convExport';
import { useI18n } from '../i18n';
import { closeModal, setUi } from '../store';
import { Button, Callout, Checkbox, Dialog, Spinner } from '../ui';
import './convExport.css';

/** The preview shows only the beginning: the whole text of a long conversation is for the file. */
const PREVIEW_CHARS = 24_000;
let lastTools = false;

export function ConvExportDialog({ source, back }: { source: ConvExportSource; back?: 'conversations' }) {
  const { tr } = useI18n();
  const [data, setData] = useState<ConvExportData | null>(null);
  const [tools, setTools] = useState(lastTools);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void window.mc.conversations.exportData(source).then((d) => { if (live) setData({ ...d, title: shownTitle(d.title) }); });
    return () => { live = false; };
  }, [JSON.stringify(source)]); // eslint-disable-line react-hooks/exhaustive-deps

  const markdown = useMemo(() => (data?.ok ? renderExport(data, tools) : ''), [data, tools, tr]);
  const counts = useMemo(() => {
    let messages = 0, calls = 0;
    for (const item of data?.items ?? []) if (item.kind === 'tool') calls++; else messages++;
    return { messages, calls };
  }, [data]);

  const close = () => { if (back) setUi({ modal: { kind: 'conversations', restore: true } }); else closeModal(); };
  const toggleTools = (on: boolean) => { lastTools = on; setTools(on); };
  const run = async (action: 'file' | 'copy' | 'note') => {
    if (!data?.ok || busy) return;
    if (action === 'copy') { copyExport(markdown); return; }
    if (action === 'note') { if (saveExportAsNote(data, markdown)) closeModal(); return; }
    setBusy(true);
    try { if (await saveExportToFile(data, markdown)) close(); } finally { setBusy(false); }
  };

  const failed = data && !data.ok;
  return (
    <Dialog
      open
      onClose={close}
      title={tr('Eksportuj rozmowę do Markdown')}
      size="xl"
      testId="dialog-conv-export"
      className="convx-dialog"
      footer={<>
        <Button testId="dialog-conv-export-cancel" onClick={close}>{back ? tr('Wróć') : tr('Anuluj')}</Button>
        <Button testId="dialog-conv-export-save-note" disabled={!data?.ok} onClick={() => void run('note')}>{tr('Zapisz jako notatkę')}</Button>
        <Button testId="dialog-conv-export-copy" disabled={!data?.ok} onClick={() => void run('copy')}>{tr('Kopiuj do schowka')}</Button>
        <Button testId="dialog-conv-export-save-file" variant="primary" disabled={!data?.ok || busy} onClick={() => void run('file')}>{tr('Zapisz do pliku…')}</Button>
      </>}
    >
      {!data && <div className="convx-loading"><Spinner />{tr('Wczytywanie rozmowy…')}</div>}
      {failed && <Callout tone="danger" testId="conv-export-error">{data.error === 'not-found' || data.error === 'unknown' ? tr('Nie znaleziono pliku tej rozmowy.') : tr('Nie udało się odczytać tej rozmowy.')}</Callout>}
      {data?.ok && (
        <>
          <div className="convx-summary">
            <span className="convx-title" title={data.title}>{data.title || tr('Rozmowa bez tytułu')}</span>
            <span className="convx-note">{tr('Wiadomości: {count}', { count: counts.messages })} · {tr('Wywołania narzędzi: {count}', { count: counts.calls })} · {tr('Znaki: {count}', { count: markdown.length.toLocaleString() })}</span>
          </div>
          <Checkbox testId="conv-export-tools" checked={tools} onChange={toggleTools}
            label={<>{tr('Dołącz wywołania narzędzi')} <span className="convx-note">{tr('(jedna linia na wywołanie, bez wyników narzędzi)')}</span></>} />
          {data.capped && <div className="convx-note">{tr('Rozmowa jest bardzo długa: wyeksportowano tylko jej początek.')}</div>}
          <pre data-testid="conv-export-preview" className="convx-preview" role="region" tabIndex={0} aria-label={tr('Podgląd')}>{markdown.length > PREVIEW_CHARS ? `${markdown.slice(0, PREVIEW_CHARS)}\n…` : markdown}</pre>
        </>
      )}
    </Dialog>
  );
}
