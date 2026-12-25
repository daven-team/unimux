// Asking before closing a grid, a cell or the app while Claude or Codex agents are in the middle of a turn. Waiting-for-you and
// idle cells do not count. "Do not ask again" turns the setting off (Settings > App settings turns it back on).
// 1.3.0: quitting asks about the threads of Agent mode and the runs of workflows and routines too, which only main knows.
// Quitting also asks while SFTP transfers run (always: the shutdown would cancel them), before the agents question.
import { allCellIds, namesList, NO_CHAT_WORK, shouldConfirmClose, splitChatWork, workingAgents, type ChatWork } from '../../shared/agentWork';
import { isActive } from '../../shared/sftp';
import { NO_WORK, sumWork, type DetachedWork } from '../../shared/detached';
import { updateSettings } from '../../shared/state';
import { ATTENTION_KINDS } from '../../shared/waiting';
import { tr } from './i18n';
import { useSftpStore } from './sftpStore';
import { hasUnsavedEdits, unsavedTexts, useUnsavedForms } from './shell/unsavedEdits';
import { askChoice, askChoiceChecked, getS, getUi, update, useStore } from './store';

export type CloseKind = 'tab' | 'cell' | 'app';

const TITLES = {
  tab: 'Zamknąć zakładkę, w której pracują agenci?',
  cell: 'Zamknąć pracującego agenta?',
  app: 'Zamknąć aplikację, gdy agenci pracują?',
} as const;

/** Resolves true when closing may go on: nothing affected is working, the setting is off, or the user chose "Close anyway".
 * `chat`: what works outside the cells and ends too; like the cells, a thread that waits for the user does not count. */
export async function confirmCloseWorking(cellIds: Iterable<string>, kind: CloseKind, chat: ChatWork = NO_CHAT_WORK): Promise<boolean> {
  const s = getS();
  const ui = getUi();
  const working = workingAgents(s, cellIds, ui.statuses, ui.sessionTitles);
  const waiting = Object.keys(ui.waits).filter((id) => ATTENTION_KINDS.has(ui.waits[id].kind));
  working.push(...splitChatWork(chat, [...working.map((w) => w.cellId), ...waiting]).working);
  if (!shouldConfirmClose(s, working)) return true;
  const body = tr('Pracujący agenci ({count}): {names}. Ich bieżąca tura zostanie przerwana.', {
    count: working.length, names: namesList(working.map((w) => w.label)),
  });
  const { value, checked } = await askChoiceChecked(tr(TITLES[kind]), body, [
    { label: tr('Zamknij mimo to'), value: 'close', danger: true },
  ], tr('Nie pytaj ponownie'));
  if (value !== 'close') return false;
  if (checked) update((st) => updateSettings(st, { confirmCloseWorking: false }));
  return true;
}

/** SFTP transfers a quit would stop: queued, running or waiting for a conflict answer, and folder walks still being prepared. */
export function activeTransferCount(): number {
  const { transfers, preparing } = useSftpStore.getState();
  return transfers.filter((i) => isActive(i.state)).length + preparing.length;
}

/** Resolves true when quitting may go on: no SFTP transfer runs, or the user chose "Quit anyway" (the shutdown cancels them). */
export async function confirmQuitTransfers(): Promise<boolean> {
  const count = activeTransferCount();
  if (!count) return true;
  const choice = await askChoice(tr('Zamknąć aplikację w trakcie transferów?'), tr('Transfery w toku: {count}. Zamknięcie aplikacji je przerwie.', { count }), [
    { label: tr('Zakończ mimo to'), value: 'quit', danger: true },
  ]);
  return choice === 'quit';
}

/** What was typed and is kept nowhere: in this window, and the texts that the detached ones report. */
const hasTyped = (): boolean => hasUnsavedEdits() || detachedWork().typed !== undefined;

/** Resolves true when quitting may go on although something typed is kept nowhere; each text is named, a form is on the screen. */
async function confirmQuitEdits(): Promise<boolean> {
  const lines = [
    ...(useUnsavedForms.getState().forms.some((form) => form.isDirty && !form.label) ? [tr('Zamknięcie aplikacji odrzuci zmiany w otwartym formularzu.')] : []),
    ...unsavedTexts(), ...(detachedWork().typed ?? []),
  ];
  const choice = await askChoice(tr('Odrzucić niezapisane zmiany?'), lines.join('\n'), [
    { label: tr('Zakończ mimo to'), value: 'quit', danger: true },
  ]);
  return choice === 'quit';
}

/**
 * Unsaved database work (1.0.0: open transactions of SQL tabs, staged edits of table tabs). The database module registers it
 * when it starts, so this file does not load it: `pending` says whether quitting must ask, `ask` asks (true: quit anyway).
 */
export interface QuitWork {
  pending(): boolean; ask(): Promise<boolean>; subscribe(changed: () => void): void;
  /** 1.1.2: this window's own counts (the update question adds the detached windows' ones). */
  counts?(): { tx: number; staged: number; redis: number };
}
let databaseWork: QuitWork | null = null;
let databaseChanged: () => void = () => {};
export function setDatabaseQuitWork(work: QuitWork): void {
  databaseWork = work;
  work.subscribe(() => databaseChanged());
  databaseChanged();
}

/** This window's unsaved database work (none while the database module has not started). */
export const databaseCounts = (): { tx: number; staged: number; redis: number } => databaseWork?.counts?.() ?? { tx: 0, staged: 0, redis: 0 };

/** 1.0.8: the unsaved database work of the detached windows (they report it through main), by window id. */
const awayWork = new Map<string, DetachedWork>();
export function setDetachedWork(windowId: string, work: DetachedWork | null): void {
  if (work) awayWork.set(windowId, work); else if (!awayWork.delete(windowId)) return;
  databaseChanged();
}
/** What the detached windows hold together (the quit question counts it with this window's own). */
export const detachedWork = (): DetachedWork => (awayWork.size ? sumWork(awayWork.values()) : NO_WORK);

/**
 * Tells main whether quitting must ask first (some agent works and the setting is on, or SFTP transfers run), so a quit with
 * nothing to ask about never waits for this window. Main then asks through 'app:confirm-quit'.
 */
export function initQuitGuard(): void {
  const agentsWork = (): boolean => {
    const { s, ui } = useStore.getState();
    return shouldConfirmClose(s, workingAgents(s, allCellIds(s), ui.statuses, ui.sessionTitles));
  };
  // Each part is recomputed only when its own store changes (transfer progress arrives several times a second).
  let agents = agentsWork();
  let transfers = activeTransferCount() > 0;
  let database = databaseWork?.pending() ?? false;
  let edits = hasTyped();
  let last: boolean | undefined;
  const push = (): void => {
    const guard = agents || transfers || database || edits;
    if (guard === last) return;
    last = guard;
    window.mc.setQuitGuard(guard);
  };
  push();
  useStore.subscribe((st, prev) => {
    if (st.ui.statuses !== prev.ui.statuses || st.s.projects !== prev.s.projects || st.s.settings !== prev.s.settings || st.s.profiles !== prev.s.profiles) { agents = agentsWork(); push(); }
  });
  useSftpStore.subscribe((st, prev) => {
    if (st.transfers !== prev.transfers || st.preparing !== prev.preparing) { transfers = activeTransferCount() > 0; push(); }
  });
  useUnsavedForms.subscribe(() => { edits = hasTyped(); push(); });
  databaseChanged = () => { database = databaseWork?.pending() ?? false; edits = hasTyped(); push(); };
  // The open quit question: its dialog id, and a token so a replaced question never answers for the current one.
  let question: { token: number; dialogId: number | undefined } | null = null;
  let tokens = 0;
  // `chat`: what works outside the cells. Main holds the quit for it without this window's guard.
  window.mc.on('app:confirm-quit', (chat) => {
    // Main asks again on every further Close: "still asking" only while the question's dialog is really on screen.
    if (question?.dialogId !== undefined && getUi().dialog?.id === question.dialogId) { window.mc.answerQuit('asking'); return; }
    const token = ++tokens;
    const current = { token, dialogId: undefined as number | undefined };
    question = current;
    // Each dialog is set synchronously (before the first await), so it can be recognised right away. Running transfers are
    // asked about first, then the working agents.
    const askAgents = (): Promise<boolean> => {
      const agents = confirmCloseWorking(allCellIds(getS()), 'app', chat);
      current.dialogId = getUi().dialog?.id;
      return agents;
    };
    // Database work (open transactions, staged edits) is asked about first, then running transfers, then the working agents.
    const askRest = (): Promise<boolean> => (activeTransferCount() === 0 ? askAgents() : (async () => {
      const transfers = confirmQuitTransfers();
      current.dialogId = getUi().dialog?.id;
      if (!(await transfers) || question !== current) return false;
      return askAgents();
    })());
    const askDatabase = (): Promise<boolean> => (!databaseWork?.pending() ? askRest() : (async () => {
      const db = databaseWork.ask();
      current.dialogId = getUi().dialog?.id;
      if (!(await db) || question !== current) return false;
      return askRest();
    })());
    // What was typed and not saved comes first: its form is on screen.
    const answer = !hasTyped() ? askDatabase() : (async () => {
      const discard = confirmQuitEdits();
      current.dialogId = getUi().dialog?.id;
      if (!(await discard) || question !== current) return false;
      return askDatabase();
    })();
    window.mc.answerQuit('asking');
    void answer.catch(() => true).then((go) => {
      if (question !== current) return;
      question = null;
      window.mc.answerQuit(go ? 'quit' : 'cancel');
    });
  });
}
