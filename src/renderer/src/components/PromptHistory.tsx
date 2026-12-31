// What the user wrote to their agents last, from every conversation: Enter puts it into the cell that was in use, without sending
// it, so it can be changed first. The backend reads it from the index of the conversation search.
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { ConvPrompt, ConvPrompts } from '../../../shared/convSearch';
import { folderBaseName } from '../../../shared/github';
import { formatAgo } from '../../../shared/i18n';
import { isMachineText } from '../../../shared/machineText';
import { foldText } from '../../../shared/noteTools';
import { findCell } from '../../../shared/state';
import { pasteIntoCell } from '../actions';
import { cellTitle } from '../cellNames';
import { useI18n } from '../i18n';
import { leaveSettings } from '../settings/openSettings';
import { closeModal, getS, getUi, toast } from '../store';
import { Dialog, EmptyState, Item, PanelList, SearchField, Spinner } from '../ui';
import { ProviderIcon } from './ProviderIcons';
import './promptHistory.css';

const POLL_MS = 1500;
const MOST_ROWS = 100;
const TITLE_CHARS = 300;

async function wholeText({ text, cut, file, index }: ConvPrompt): Promise<string> {
  if (!cut) return text;
  const message = (await window.mc.conversations.transcript(file).catch(() => null))?.messages[index];
  return message?.role === 'user' ? message.text : text;
}

export function PromptHistory() {
  const { tr, language } = useI18n();
  const [answer, setAnswer] = useState<ConvPrompts | null>(null);
  const [query, setQuery] = useState('');
  const words = useDeferredValue(query);
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  /** The cell that was in use when the window opened. */
  const [target] = useState(() => {
    const id = getUi().focusedCellId;
    const cell = id ? findCell(getS(), id)?.cell : undefined;
    return cell && { id: cell.id, name: cellTitle(cell, getS(), getUi().sessionTitles, tr) };
  });

  // While the index is being built the list grows.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isOpen = true;
    const ask = () => void window.mc.conversations.prompts().catch(() => ({ ok: false, prompts: [], indexing: null })).then((next) => {
      if (!isOpen) return;
      setAnswer(next);
      if (next.indexing) timer = setTimeout(ask, POLL_MS);
    });
    ask();
    return () => { isOpen = false; clearTimeout(timer); };
  }, []);

  const own = useMemo(() => (answer?.prompts ?? []).filter(({ text, cut }) => !isMachineText(text, cut)).map((prompt) => ({ prompt, folded: foldText(prompt.text) })), [answer]);
  const rows = useMemo(() => {
    const wanted = foldText(words).split(/\s+/).filter(Boolean);
    return own.filter(({ folded }) => wanted.every((word) => folded.includes(word))).slice(0, MOST_ROWS).map(({ prompt }) => prompt);
  }, [own, words]);
  useEffect(() => { setSel(0); }, [words]);
  useEffect(() => { listRef.current?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' }); }, [sel]);

  const use = async (prompt: ConvPrompt | undefined) => {
    if (!prompt) return;
    const text = await wholeText(prompt);
    closeModal();
    if (target && findCell(getS(), target.id)) {
      leaveSettings();
      pasteIntoCell(target.id, text);
      return;
    }
    window.mc.clipboardWrite(text);
    toast(tr('Skopiowano'));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (step) { e.preventDefault(); setSel(Math.max(0, Math.min(rows.length - 1, sel + step))); }
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void use(rows[sel]); }
  };

  const now = Date.now();
  return (
    <Dialog open onClose={closeModal} title={tr('Moje ostatnie prompty')} testId="dialog-prompt-history" size="lg">
      <div className="prompt-history">
        <SearchField testId="prompt-history-query" className="prompt-history__field" autoFocus value={query} onChange={setQuery} onKeyDown={onKeyDown} placeholder={tr('Szukaj tekstu…')}
          role="combobox" aria-label={tr('Moje ostatnie prompty')} aria-expanded={rows.length > 0} aria-controls={rows.length ? listId : undefined}
          aria-activedescendant={rows.length ? `${listId}-${sel}` : undefined} />
        <div className="prompt-history__status" role="status">
          {answer?.indexing && <Spinner />}
          {target ? tr('Enter wkleja do komórki „{name}” bez wysyłania.', { name: target.name }) : tr('Enter kopiuje prompt do schowka.')}
        </div>
        {answer && !rows.length && !answer.indexing && <EmptyState icon="history" title={query.trim() ? tr('Żaden prompt nie ma tego tekstu.') : tr('Nie ma tu jeszcze żadnego promptu.')} />}
        {rows.length > 0 && (
          <PanelList ref={listRef} id={listId} role="listbox" ariaLabel={tr('Moje ostatnie prompty')} className="prompt-history__list">
            {rows.map((prompt, at) => (
              <Item key={`${prompt.file} ${prompt.index}`} id={`${listId}-${at}`} testId="prompt-history-row" selected={at === sel} density="two" onClick={() => void use(prompt)}
                media={<ProviderIcon provider={prompt.cli} size={16} />} title={<span data-testid="prompt-history-text" className="prompt-history__text">{prompt.text.slice(0, TITLE_CHARS)}</span>}
                description={[folderBaseName(prompt.cwd), prompt.ts > 0 && formatAgo(language, prompt.ts, now)].filter(Boolean).join(' · ')} />
            ))}
          </PanelList>
        )}
      </div>
    </Dialog>
  );
}
