// The prompt queue of an agent cell (1.0.9) in the cell's footer: one slim row while prompts wait ("2 w kolejce", the next one,
// pause / resume; a word only when it does not simply go on), a click on it opens a panel above it to add, edit, reorder (drag),
// send and delete them. The queue itself is run by renderer/promptQueue.ts; this only shows it and edits it.
import { useEffect, useRef, useState } from 'react';
import { PAUSE_LABEL, promptPreview, QUEUE_MAX_ITEMS, WAIT_LABEL, type QueuedPrompt } from '../../../shared/promptQueue';
import type { Cell } from '../../../shared/types';
import { useI18n } from '../i18n';
import {
  addToQueue, clearQueue, closeQueue, editQueuedPrompt, moveQueuedPrompt, openQueue, pauseCellQueue, queueCapable, removeQueuedPrompt,
  resumeCellQueue, sendQueuedNow, useQueueRuntime, verdictFor,
} from '../promptQueue';
import { titleWithShortcut, useShortcutText } from '../shortcuts';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Popover } from '../ui/Popover';
import { Textarea } from '../ui/Textarea';
import './promptQueue.css';

export function PromptQueueBar({ cell }: { cell: Cell }) {
  const capable = useStore((st) => queueCapable(st.s, cell));
  const open = useQueueRuntime((r) => r.open?.cellId === cell.id);
  if (!capable || (!cell.promptQueue && !open)) return null;
  return <Bar cell={cell} open={open} />;
}

function Bar({ cell, open }: { cell: Cell; open: boolean }) {
  const { tr } = useI18n();
  useShortcutText();
  // The bar in state (not a ref): the panel opened together with it needs the element in its first render.
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const items = cell.promptQueue?.items ?? [];
  const paused = cell.promptQueue?.paused;
  const due = useQueueRuntime((r) => r.countdown[cell.id]);
  // Re-read the verdict whenever the cell's status changes (it lives in the store) or a prompt was just sent.
  useStore((st) => `${st.ui.statuses[cell.id]}|${st.ui.statusDetails[cell.id]?.kind}|${st.ui.failures[cell.id]}`);
  useQueueRuntime((r) => r.sent[cell.id]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (due === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(timer);
  }, [due]);
  const verdict = verdictFor(cell.id);
  // Only what stops it: that the next prompt follows the turn is what a queue does. The panel has the reason in full.
  const state = due !== undefined
    ? tr('wysyłanie za {seconds} s', { seconds: Math.max(1, Math.ceil((due - now) / 1000)) })
    : paused ? tr(paused === 'limit' ? 'czeka na limit' : 'wstrzymana')
    : verdict.kind === 'wait' && verdict.why === 'unsure' ? tr('wyślij ręcznie') : '';
  const reason = paused ? tr(PAUSE_LABEL[paused]) : verdict.kind === 'wait' ? tr(WAIT_LABEL[verdict.why]) : tr('następny po zakończeniu tury');
  const next = items[0];
  return (
    <div ref={setBar} data-testid="queue-bar" className="queue-bar" onMouseDown={(e) => e.stopPropagation()}>
      <Button variant="ghost" size="sm" testId="queue-open" className="queue-open" aria-expanded={open}
        title={[titleWithShortcut(tr('Kolejka promptów'), 'cell.queue'), ...(items.length > 0 ? [reason] : [])].join('\n')} onClick={() => (open ? closeQueue() : openQueue(cell.id, false))}>
        <span className="queue-count">{items.length > 0 ? tr('{count} w kolejce', { count: items.length }) : tr('Kolejka promptów')}</span>
        {state && items.length > 0 && <span className="queue-state">{state}</span>}
        {next && <span className="queue-next">{promptPreview(next.text)}</span>}
      </Button>
      {due !== undefined
        ? <Button variant="ghost" size="sm" className="queue-cancel" onClick={() => pauseCellQueue(cell.id)}>{tr('Anuluj')}</Button>
        : items.length > 0 && (paused
          ? <IconButton icon="play" size="sm" label={tr('Wznów kolejkę')} onClick={() => resumeCellQueue(cell.id)} />
          : <IconButton icon="pause" size="sm" label={tr('Wstrzymaj kolejkę')} onClick={() => pauseCellQueue(cell.id)} />)}
      {open && <Panel cell={cell} items={items} anchor={bar} reason={paused || (verdict.kind === 'wait' && verdict.why !== 'working') ? reason : undefined} />}
    </div>
  );
}

/**
 * The panel above the bar: a Popover, so Esc (one layer at a time, never into the terminal) and a press outside close it. The
 * edit field keeps Esc to itself (data-ui-own-escape): there it only cancels the edit.
 */
function Panel({ cell, items, anchor, reason }: { cell: Cell; items: QueuedPrompt[]; anchor: HTMLDivElement | null; /** Why the next prompt does not simply follow the turn. */ reason?: string }) {
  const { tr } = useI18n();
  const composeRef = useRef<HTMLTextAreaElement>(null);
  const openState = useQueueRuntime((r) => r.open);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  // The dragged prompt also in a ref: the drop may come before React re-rendered with the state.
  const dragged = useRef<string | null>(null);
  const paused = cell.promptQueue?.paused;

  // The shortcut and the palette open the panel with the add field focused (again when it is already open). A frame later:
  // the popover is hidden while it measures its first place, and a hidden field takes no focus.
  useEffect(() => {
    if (!openState?.compose) return;
    const frame = requestAnimationFrame(() => composeRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [openState?.seq, openState?.compose]);

  const add = () => {
    if (!draft.trim()) return;
    addToQueue(cell.id, draft);
    setDraft('');
  };
  const saveEdit = () => {
    if (editing) editQueuedPrompt(cell.id, editing.id, editing.text);
    setEditing(null);
  };

  return (
    <Popover open anchor={anchor} onClose={closeQueue} placement="top-start" ariaLabel={tr('Kolejka promptów')} testId="queue-panel" className="queue-panel">
      <div className="queue-panel-head">
        <span className="queue-panel-title">{tr('Kolejka promptów')}</span>
        <span className="queue-panel-hint">{(items.length > 0 && reason) || tr('Następny prompt trafi do agenta, gdy skończy turę.')}</span>
        <IconButton icon="close" size="sm" label={tr('Zamknij')} onClick={closeQueue} />
      </div>
      {items.length > 0 && <ol className="queue-list" onDragOver={(e) => e.preventDefault()}>
        {items.map((item, index) => (
          <li key={item.id}
            data-testid={`queue-item-${item.id}`}
            className={`queue-item${drag?.id === item.id ? ' dragging' : ''}${drag && drag.over === index && drag.id !== item.id ? ' over' : ''}`}
            draggable={editing?.id !== item.id}
            onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.id); dragged.current = item.id; setDrag({ id: item.id, over: index }); }}
            onDragOver={(e) => { e.preventDefault(); if (drag && drag.over !== index) setDrag({ ...drag, over: index }); }}
            onDrop={(e) => { e.preventDefault(); if (dragged.current) moveQueuedPrompt(cell.id, dragged.current, index); dragged.current = null; setDrag(null); }}
            onDragEnd={() => { dragged.current = null; setDrag(null); }}
          >
            <span className="queue-grip" title={tr('Przeciągnij, aby zmienić kolejność')}><Icon name="grip" size={12} /></span>
            <span className="queue-index">{index + 1}</span>
            {editing?.id === item.id ? (
              <Textarea testId="queue-edit" className="queue-edit" autoFocus value={editing.text} rows={2} autoGrow maxRows={8} data-ui-own-escape=""
                onChange={(text) => setEditing({ id: item.id, text })}
                onBlur={saveEdit}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Escape') { e.preventDefault(); setEditing(null); }
                  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEdit(); }
                }} />
            ) : (
              <span data-testid="queue-text" className="queue-text" title={tr('Kliknij, aby edytować')} onClick={() => setEditing({ id: item.id, text: item.text })}>{item.text}</span>
            )}
            <span className="queue-item-actions">
              <IconButton icon="send" size="sm" label={tr('Wyślij teraz')} onClick={() => sendQueuedNow(cell.id, item.id)} />
              <IconButton icon="close" size="sm" label={tr('Usuń')} onClick={() => removeQueuedPrompt(cell.id, item.id)} />
            </span>
          </li>
        ))}
      </ol>}
      <div data-testid="queue-compose" className="queue-compose">
        <Textarea ref={composeRef} value={draft} rows={2} autoGrow maxRows={6}
          placeholder={tr('Dodaj prompt do kolejki (Enter dodaje, Shift+Enter nowa linia)')}
          disabled={items.length >= QUEUE_MAX_ITEMS}
          onChange={setDraft}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); add(); }
            if (e.key === 'Escape') { e.preventDefault(); closeQueue(); }
          }} />
      </div>
      <div data-testid="queue-panel-foot" className="queue-panel-foot">
        <Button variant="primary" size="sm" disabled={!draft.trim()} onClick={add}>{tr('Dodaj')}</Button>
        <span className="queue-panel-spacer" />
        {items.length > 0 && (paused
          ? <Button size="sm" onClick={() => resumeCellQueue(cell.id)}>{tr('Wznów kolejkę')}</Button>
          : <Button size="sm" onClick={() => pauseCellQueue(cell.id)}>{tr('Wstrzymaj kolejkę')}</Button>)}
        {items.length > 0 && <Button size="sm" onClick={() => clearQueue(cell.id)}>{tr('Wyczyść')}</Button>}
      </div>
    </Popover>
  );
}
