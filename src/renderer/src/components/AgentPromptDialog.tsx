// "Wyślij prompt do wielu agentów" (1.1.1): one prompt to the checked Claude Code and Codex cells of every grid and window. Only an
// agent idle at its prompt gets it now; a busy one is skipped with the reason, or its prompt goes to the cell's prompt queue.
// shared/agentPrompt.ts decides, renderer/agentPrompt.ts asks the windows (the states shown here are probed every second).
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  agentTargets, initialSelection, planCounts, quickSelect, summarizeOutcomes, targetAction, TARGET_STATE_LABEL,
  type AgentPromptOutcome, type QuickSelection, type TargetState,
} from '../../../shared/agentPrompt';
import { cellLabel } from '../../../shared/agentWork';
import { cellOwners } from '../../../shared/detached';
import { cellShell, shownProfileName } from '../../../shared/profiles';
import { hasSnippetVars } from '../../../shared/snippetVars';
import { getProfile } from '../../../shared/state';
import { pushHistory } from '../../../shared/ssh';
import type { AppState } from '../../../shared/types';
import { requestAgentPrompt } from '../agentPrompt';
import { useI18n } from '../i18n';
import { fillSnippetForCells } from '../snippetSend';
import { closeModal, getS, getUi, toast, useStore } from '../store';
import { ProviderIcon } from './ProviderIcons';
import { Button, Checkbox, Dialog, EmptyState, Textarea } from '../ui';
import './agentPrompt.css';

/** Kept while the app runs: the last prompts (Up in an empty box recalls them) and the queue option. */
let history: string[] = [];
let queueBusyPref = true;
const PROBE_MS = 1000;

/** Until the first probe answers: a guess from the status this window knows (the detached windows report theirs). */
function guessState(cellId: string): TargetState {
  const status = getUi().statuses[cellId];
  if (status === 'working') return 'working';
  if (status === 'exited') return 'exited';
  return status === undefined ? 'notStarted' : 'ready';
}

export function AgentPromptDialog({ tabId }: { tabId?: string }) {
  const { tr } = useI18n();
  const projects = useStore((st) => st.s.projects);
  const profiles = useStore((st) => st.s.profiles);
  const settings = useStore((st) => st.s.settings);
  const detachedWindows = useStore((st) => st.s.detachedWindows);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const targets = useMemo(() => agentTargets({ projects, profiles }), [projects, profiles]);
  const owners = useMemo(() => cellOwners({ projects, detachedWindows }), [projects, detachedWindows]);
  const [checked, setChecked] = useState<Set<string>>(() => initialSelection(agentTargets(getS()), tabId));
  const [text, setText] = useState('');
  const [queueBusy, setQueueBusy] = useState(queueBusyPref);
  const [fillVars, setFillVars] = useState(true);
  const [states, setStates] = useState<Record<string, TargetState>>({});
  const [sending, setSending] = useState(false);
  const [recall, setRecall] = useState<number | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const targetIds = targets.map((t) => t.cellId).join(',');

  // The states come from the window that holds each cell (a detached grid's cells too), refreshed while the dialog is open.
  useEffect(() => {
    let alive = true;
    const ids = targetIds ? targetIds.split(',') : [];
    const probe = async () => {
      if (!ids.length) return;
      const out = await requestAgentPrompt({ mode: 'probe', queueBusy: false, items: ids.map((cellId) => ({ cellId, text: textRef.current })) });
      if (!alive) return;
      setStates((prev) => {
        const next: Record<string, TargetState> = {};
        for (const id of ids) next[id] = out[id]?.state ?? prev[id] ?? 'unreachable';
        return ids.every((id) => prev[id] === next[id]) && Object.keys(prev).length === ids.length ? prev : next;
      });
    };
    void probe();
    const timer = window.setInterval(() => void probe(), PROBE_MS);
    return () => { alive = false; window.clearInterval(timer); };
  }, [targetIds]);

  const stateOf = (cellId: string): TargetState => states[cellId] ?? guessState(cellId);
  const shownStates = Object.fromEntries(targets.map((t) => [t.cellId, stateOf(t.cellId)]));
  const ordered = targets.filter((t) => checked.has(t.cellId)).map((t) => t.cellId);
  const plan = planCounts(ordered, shownStates, queueBusy);
  const usesVars = hasSnippetVars(text);

  const labelOf = (cellId: string): string => {
    const s = getS();
    for (const p of s.projects) for (const t of p.tabs) for (const c of t.cells) {
      if (c.id === cellId) return cellLabel(c, getUi().sessionTitles, shownProfileName(getProfile(s, c.profileId), cellShell(c, s.settings.shell), tr));
    }
    return cellId;
  };

  const pick = (kind: QuickSelection) => setChecked((cur) => quickSelect(kind, targets, cur, shownStates, tabId ?? activeTabId(getS())));

  const send = async () => {
    if (sending || !text.trim() || !ordered.length) return;
    let texts: Map<string, string> | null = null;
    if (fillVars && usesVars) {
      texts = await fillSnippetForCells({ id: 'agent-prompt', name: tr('Prompt'), text, autoSend: true }, ordered);
      if (!texts) return;
    }
    setSending(true);
    const items = ordered.map((cellId) => ({ cellId, text: texts?.get(cellId) ?? text })).filter((i) => i.text.trim());
    const out = await requestAgentPrompt({ mode: 'send', queueBusy, items });
    for (const i of items) if (!out[i.cellId]) out[i.cellId] = { state: 'unreachable', result: 'skipped' };
    history = pushHistory(history, text);
    queueBusyPref = queueBusy;
    closeModal();
    toast(summaryText(out, labelOf, tr), summarizeOutcomes(out).sent + summarizeOutcomes(out).queued ? 'info' : 'error');
  };

  const toggle = (cellId: string, on: boolean) => setChecked((cur) => { const n = new Set(cur); if (on) n.add(cellId); else n.delete(cellId); return n; });

  return (
    <Dialog
      open
      onClose={closeModal}
      title={tr('Wyślij prompt do wielu agentów')}
      size="lg"
      testId="dialog-agent-prompt"
      className="agent-prompt"
      footer={<>
        <span data-testid="agent-prompt-plan" className="agent-prompt-plan">{tr('Teraz: {send} · do kolejki: {queue} · pominięte: {skip}', { send: plan.send, queue: plan.queue, skip: plan.skip })}</span>
        <Button testId="dialog-agent-prompt-cancel" onClick={closeModal}>{tr('Zamknij')}</Button>
        <Button testId="dialog-agent-prompt-send" variant="primary" disabled={sending || !text.trim() || !plan.send && !plan.queue} onClick={() => void send()}>
          {queueBusy ? tr('Wyślij teraz do wolnych, resztę dodaj do kolejki') : tr('Wyślij do wolnych ({count})', { count: plan.send })}
        </Button>
      </>}
    >
      {!targets.length ? <EmptyState icon="agent" title={tr('Żadna siatka nie ma komórki Claude ani Codex.')} /> : <>
        <Textarea testId="agent-prompt-text" className="agent-prompt-text" rows={5} autoFocus spellCheck={false} aria-label={tr('Prompt')} value={text}
          placeholder={tr('Prompt (Enter: nowa linia, Ctrl+Enter: wyślij)')}
          onChange={(value) => { setText(value); setRecall(null); }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void send(); }
            if (e.key === 'ArrowUp' && (!text || recall !== null) && history.length) {
              e.preventDefault();
              const i = recall === null ? history.length - 1 : Math.max(0, recall - 1);
              setRecall(i); setText(history[i]);
            }
          }} />
        <div data-testid="agent-prompt-options" className="agent-prompt-options">
          <Checkbox testId="agent-prompt-queue" checked={queueBusy} onChange={setQueueBusy} label={tr('Zajętym agentom dodaj prompt do ich kolejki')} />
          {usesVars && <Checkbox testId="agent-prompt-vars" checked={fillVars} onChange={setFillVars} label={tr('Wypełnij zmienne {{...}} przed wysłaniem')} />}
        </div>
        <div className="agent-prompt-quick">
          <Button size="sm" variant="ghost" onClick={() => pick('grid')}>{tr('Agenci tej siatki')}</Button>
          <Button size="sm" variant="ghost" onClick={() => pick('all')}>{tr('Agenci wszystkich siatek')}</Button>
          <Button size="sm" variant="ghost" onClick={() => pick('idle')}>{tr('Tylko wolni')}</Button>
          <Button size="sm" variant="ghost" onClick={() => pick('none')}>{tr('Odznacz wszystkie')}</Button>
        </div>
        <ul className="agent-prompt-targets">
          {targets.map((t) => {
            const project = projects.find((p) => p.id === t.projectId);
            const tab = project?.tabs.find((g) => g.id === t.tabId);
            const cell = tab?.cells.find((c) => c.id === t.cellId);
            if (!project || !tab || !cell) return null;
            const state = stateOf(t.cellId);
            const action = targetAction(state, queueBusy);
            const on = checked.has(t.cellId);
            const label = cellLabel(cell, sessionTitles, shownProfileName(getProfile({ profiles } as AppState, cell.profileId), cellShell(cell, settings.shell), tr));
            return (
              <li key={t.cellId} data-testid={`agent-prompt-row-${t.cellId}`} data-state={on ? `will-${action}` : 'off'} className="agent-prompt-row">
                <Checkbox testId="agent-prompt-check" className="agent-prompt-check" checked={on} onChange={(next) => toggle(t.cellId, next)} label={<>
                  <span className="agent-prompt-icon"><ProviderIcon provider={t.cli} size={14} /></span>
                  <span data-testid="agent-prompt-name" className="agent-prompt-name">{label}</span>
                  <span data-testid="agent-prompt-place" className="agent-prompt-place">{tab.name} · {project.name}{owners.has(t.cellId) ? ` · ${tr('osobne okno')}` : ''}</span>
                </>} />
                <span data-testid="agent-prompt-state" className={`agent-prompt-state st-${state}`}>{tr(TARGET_STATE_LABEL[state])}</span>
                <span data-testid="agent-prompt-action" className="agent-prompt-action">{on ? tr(action === 'send' ? 'wyśle teraz' : action === 'queue' ? 'do kolejki' : 'pominie') : ''}</span>
              </li>
            );
          })}
        </ul>
      </>}
    </Dialog>
  );
}

function activeTabId(s: AppState): string | undefined {
  const p = s.projects.find((x) => x.id === s.activeProjectId);
  return p?.activeTabId ?? undefined;
}

/** "Wysłano do 3, w kolejce 1, pominięto 1", and which cells were skipped and why (the first three). */
function summaryText(out: Record<string, AgentPromptOutcome>, labelOf: (cellId: string) => string, tr: ReturnType<typeof useI18n>['tr']): string {
  const sum = summarizeOutcomes(out);
  const head = tr('Wysłano do {sent}, w kolejce {queued}, pominięto {skipped}', sum);
  const skipped = Object.entries(out).filter(([, o]) => o.result !== 'sent' && o.result !== 'queued');
  if (!skipped.length) return head;
  const list = skipped.slice(0, 3).map(([id, o]) => `${labelOf(id)} (${tr(TARGET_STATE_LABEL[o.state])})`).join(', ');
  return `${head}: ${list}${skipped.length > 3 ? ', …' : ''}`;
}
