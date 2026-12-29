// "Wysyłanie masowe" (bulk send, spec 10.5, D10): one command to the checked SSH cells of a grid, over the existing data port.
import { useMemo, useRef, useState } from 'react';
import { broadcastProblem, broadcastRowState, broadcastSend, broadcastTargets, currentBroadcastResult, pushHistory, sshCellsOfTab, stampBroadcastResults, type StampedBroadcastResult } from '../../../../shared/ssh';
import { useI18n } from '../../i18n';
import { closeModal, useStore } from '../../store';
import { useSshStore } from '../../sshStore';
import { terminals } from '../../terminals/TerminalManager';
import { Button, Checkbox, Dialog, EmptyState, Textarea } from '../../ui';
import './ssh.css';

let history: string[] = [];

export function BroadcastDialog({ projectId, tabId }: { projectId: string; tabId: string }) {
  const { tr } = useI18n();
  const tab = useStore((st) => st.s.projects.find((p) => p.id === projectId)?.tabs.find((t) => t.id === tabId));
  const hosts = useStore((st) => st.s.sshHosts);
  const sessions = useSshStore((st) => st.sessions);
  const prompts = useSshStore((st) => st.prompts);
  const cells = useMemo(() => (tab ? sshCellsOfTab(tab, hosts) : []), [tab, hosts]);
  const rows = broadcastTargets(cells, sessions, prompts);
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [enter, setEnter] = useState(true);
  const [text, setText] = useState('');
  const [results, setResults] = useState<Record<string, StampedBroadcastResult>>({});
  const [recall, setRecall] = useState<number | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const checked = rows.filter((r) => r.enabled && !unchecked.has(r.cellId));
  const problem = broadcastProblem(text);

  const send = () => {
    if (!text.trim() || problem || !checked.length) return;
    // Connected is decided at send time, not when the dialog was opened.
    const next = broadcastSend(checked.map((r) => r.cellId), useSshStore.getState().sessions, text, enter, (cellId, t, submit) => terminals.paste(cellId, t, submit, { focus: false }));
    setResults(stampBroadcastResults(next, useSshStore.getState().sessions));
    history = pushHistory(history, text);
    setText('');
    setRecall(null);
    area.current?.focus();
  };

  return (
    <Dialog
      open
      onClose={closeModal}
      title={`${tr('Wysyłanie masowe: jedno polecenie do wielu sesji')}${tab ? ` · ${tab.name}` : ''}`}
      size="lg"
      testId="dialog-ssh-broadcast"
      initialFocus={cells.length ? area : undefined}
      footer={<>
        <Button testId="dialog-ssh-broadcast-cancel" onClick={closeModal}>{tr('Zamknij')}</Button>
        <Button testId="dialog-ssh-broadcast-send" variant="primary" disabled={!text.trim() || !!problem || !checked.length} onClick={send}>{tr('Wyślij do {count}', { count: checked.length })}</Button>
      </>}
    >
      {!cells.length ? <EmptyState icon="server" title={tr('Ta siatka nie ma sesji SSH')} /> : (
        <div className="ssh-broadcast">
          <Textarea ref={area} className="ssh-mono-input" rows={4} spellCheck={false} aria-label={tr('Wysyłanie masowe')} invalid={!!problem} value={text}
            onChange={(value) => { setText(value); setRecall(null); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
              if (e.key === 'ArrowUp' && (!text || recall !== null) && history.length) {
                e.preventDefault();
                const i = recall === null ? history.length - 1 : Math.max(0, recall - 1);
                setRecall(i); setText(history[i]);
              }
              e.stopPropagation();
            }} />
          {problem && <div className="ssh-error" role="alert">{tr(problem)}</div>}
          <Checkbox checked={enter} onChange={setEnter} label={tr('Naciśnij Enter po wysłaniu')} />
          <div className="ssh-row">
            <Button variant="ghost" size="sm" onClick={() => setUnchecked(new Set())}>{tr('Zaznacz wszystkie')}</Button>
            <Button variant="ghost" size="sm" onClick={() => setUnchecked(new Set(rows.map((r) => r.cellId)))}>{tr('Odznacz wszystkie')}</Button>
          </div>
          <ul data-testid="ssh-targets" className="ssh-targets">
            {rows.map((r) => (
              <li key={r.cellId} className="ui-row" data-state={r.enabled ? undefined : 'disabled'}>
                <Checkbox className="ssh-target" disabled={!r.enabled} checked={r.enabled && !unchecked.has(r.cellId)}
                  onChange={(on) => setUnchecked((u) => { const n = new Set(u); if (on) n.delete(r.cellId); else n.add(r.cellId); return n; })}
                  label={<span className="ssh-target-text"><span className="ssh-target-name">{r.label}</span><span className="ssh-target-endpoint">{r.endpoint}</span></span>} />
                <span data-testid="ssh-target-state" className="ssh-target-state">{(() => { const key = broadcastRowState(r, currentBroadcastResult(results[r.cellId], sessions[r.cellId])); return key ? tr(key) : ''; })()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}
