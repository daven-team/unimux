// Asking before closing a grid, a cell or the app while Claude or Codex agents are in the middle of a turn. Waiting-for-you and
// idle cells do not count. "Do not ask again" turns the setting off (Settings > App settings turns it back on).
// 1.3.0: quitting asks about the threads of Agent mode and the runs of workflows and routines too, which only main knows.
// Closing the window asks first whether unimux stays in the background, where everything goes on; the rest is asked only when it ends.
// Quitting also asks while SFTP transfers run (always: the shutdown would cancel them), before the agents question.
import { allCellIds, namesList, NO_CHAT_WORK, shouldConfirmClose, splitChatWork, type ChatWork, type CloseQuestion, type WorkingAgent } from '../../shared/agentWork';
import { isActive } from '../../shared/sftp';
import { NO_WORK, sumWork, type DetachedWork } from '../../shared/detached';
import { updateSettings } from '../../shared/state';
import { limitTimeParts } from '../../shared/limitReset';
import { ATTENTION_KINDS } from '../../shared/waiting';
import { chosenLanguage, tr } from './i18n';
import { useSftpStore } from './sftpStore';
import { hasUnsavedEdits, unsavedTexts, useUnsavedForms } from './shell/unsavedEdits';
import { workingCells } from './cellNames';
import { askChoice, askChoiceChecked, closeDialog, getS, getUi, update, useStore } from './store';

export type CloseKind = 'tab' | 'cell';

const TITLES = {
  tab: 'Zamknąć zakładkę, w której pracują agenci?',
  cell: 'Zamknąć pracującego agenta?',
} as const;

/** Resolves true when closing may go on: nothing affected is working, the setting is off, or the user chose "Close anyway". */
export async function confirmCloseWorking(cellIds: Iterable<string>, kind: CloseKind): Promise<boolean> {
  const working = workingCells(cellIds);
  if (!shouldConfirmClose(getS(), working)) return true;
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

/** Everybody who works, in the cells and outside them; like a cell, a thread that waits for the user does not count. */
function workingAnywhere(chat: ChatWork): WorkingAgent[] {
  const { waits } = getUi();
  const working = workingCells(allCellIds(getS()));
  const waiting = Object.keys(waits).filter((id) => ATTENTION_KINDS.has(waits[id].kind));
  return [...working, ...splitChatWork(chat, [...working.map((w) => w.cellId), ...waiting]).working];
}

/** Resolves true when unimux may end: nobody works whom the user has not just read about (`known`), the setting is off, or the
 *  user ends it although somebody does. */
async function confirmQuitWorking(chat: ChatWork, known: ReadonlySet<string>, isRestart: boolean): Promise<boolean> {
  const working = workingAnywhere(chat);
  if (!shouldConfirmClose(getS(), working) || working.every((w) => known.has(w.cellId))) return true;
  const names = namesList(working.map((w) => w.label));
  const body = working.length === 1 ? tr('Nadal pracuje: {names}. Ta praca zostanie przerwana.', { names }) : tr('Nadal pracują: {names}. Ich praca zostanie przerwana.', { names });
  const [title, label] = isRestart ? [tr('Uruchomić ponownie, gdy agenci pracują?'), tr('Uruchom ponownie')] : [tr('Zakończyć, gdy agenci pracują?'), tr('Zakończ')];
  return (await askChoice(title, body, [{ label, value: 'close', danger: true }])) === 'close';
}

/** What starts by itself while nobody works, in the words of the question. */
function whatStarts({ resume, schedule }: CloseQuestion): string[] {
  const lines: string[] = [];
  if (resume) {
    const { day, time } = limitTimeParts(resume.at, Date.now(), chosenLanguage());
    lines.push(day ? tr('Czat {name} ruszy sam {day} o {time}.', { name: resume.name, day, time }) : tr('Czat {name} ruszy sam o {time}.', { name: resume.name, time }));
  }
  if (schedule) lines.push(tr('Zaplanowane zadania ruszą o swojej porze.'));
  return lines;
}

/** Whether unimux stays in the background once its window is closed; null: the window stays open. */
function askBackground(working: readonly WorkingAgent[], about: CloseQuestion): Promise<'background' | 'quit' | null> {
  const names = namesList(working.map((w) => w.label));
  // Main asked because something goes on; when it has ended meanwhile, the last line says what the background is for.
  const body = working.length === 1 ? tr('Nadal pracuje: {names}. W tle ta praca pójdzie dalej.', { names })
    : working.length ? tr('Nadal pracują: {names}. W tle ich praca pójdzie dalej.', { names })
      : whatStarts(about).join(' ') || (about.dock ? tr('Agenci zostaną pod ręką na ekranie.') : tr('Agenci i zaplanowane zadania pracują dalej.'));
  return askChoice(tr('Zostawić unimux w tle?'), body, [
    { label: tr('Zakończ unimux'), value: 'quit', testId: 'close-quit' },
    { label: tr('Zostaw w tle'), value: 'background', primary: true, testId: 'close-to-background' },
  ], { cancelLabel: null, closeLabel: tr('Nie zamykaj okna') }) as Promise<'background' | 'quit' | null>;
}

/** SFTP transfers a quit would stop: queued, running or waiting for a conflict answer, and folder walks still being prepared. */
export function activeTransferCount(): number {
  const { transfers, preparing } = useSftpStore.getState();
  return transfers.filter((i) => isActive(i.state)).length + preparing.length;
}

/** Resolves true when quitting may go on: no SFTP transfer runs, or the user chose "Quit anyway" (the shutdown cancels them). */
async function confirmQuitTransfers(quitLabel: string): Promise<boolean> {
  const count = activeTransferCount();
  if (!count) return true;
  const choice = await askChoice(tr('Zakończyć unimux w trakcie transferów?'), tr('Transfery w toku: {count}. Zakończenie unimux je przerwie.', { count }), [
    { label: quitLabel, value: 'quit', danger: true },
  ]);
  return choice === 'quit';
}

/** What was typed and is kept nowhere: in this window, and the texts that the detached ones report. */
const hasTyped = (): boolean => hasUnsavedEdits() || detachedWork().typed !== undefined;

/** Resolves true when quitting may go on although something typed is kept nowhere; each text is named, a form is on the screen. */
async function confirmQuitEdits(quitLabel: string): Promise<boolean> {
  const lines = [
    ...(useUnsavedForms.getState().forms.some((form) => form.isDirty && !form.label) ? [tr('Zakończenie unimux odrzuci zmiany w otwartym formularzu.')] : []),
    ...unsavedTexts(), ...(detachedWork().typed ?? []),
  ];
  const choice = await askChoice(tr('Odrzucić niezapisane zmiany?'), lines.join('\n'), [
    { label: quitLabel, value: 'quit', danger: true },
  ]);
  return choice === 'quit';
}

/**
 * Unsaved database work (1.0.0: open transactions of SQL tabs, staged edits of table tabs). The database module registers it
 * when it starts, so this file does not load it: `pending` says whether quitting must ask, `ask` asks with that label on the
 * button that ends unimux (true: it may end).
 */
export interface QuitWork {
  pending(): boolean; ask(quitLabel: string): Promise<boolean>; subscribe(changed: () => void): void;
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
    const s = getS();
    return shouldConfirmClose(s, workingCells(allCellIds(s)));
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
  // The open question: why it is asked and its dialog id. A replaced one never answers for the current one.
  let question: { kind: CloseQuestion['kind']; isRestart: boolean; dialogId: number | undefined } | null = null;
  window.mc.on('app:confirm-quit', (chat, about) => {
    const isOnScreen = question?.dialogId !== undefined && getUi().dialog?.id === question.dialogId;
    // Decided without an answer: nothing is left to ask.
    if (chat === null) {
      question = null;
      if (isOnScreen) closeDialog();
      return;
    }
    const kind = about?.kind ?? 'quit';
    const isRestart = about?.restart === true;
    const work = chat ?? NO_CHAT_WORK;
    // Main asks again on every further Close: "still asking" only while the question's dialog is really on screen.
    if (isOnScreen && question?.kind === kind && question.isRestart === isRestart) { window.mc.answerQuit('asking'); return; }
    const current = { kind, isRestart, dialogId: undefined as number | undefined };
    question = current;
    /** Each dialog is set synchronously (before the first await), so it can be recognised right away. */
    const step = <T>(asked: Promise<T>): Promise<T> => { current.dialogId = getUi().dialog?.id; return asked; };
    /** What ends with unimux and is asked about in turn: what was typed (its form is on screen), database work (open
     *  transactions, staged edits), running transfers, then the working agents, unless the user has just read about them:
     *  `known`, whom the question of the close named. That question may have stood for hours, so who works is asked anew. */
    const mayEnd = async (known?: ReadonlySet<string>): Promise<boolean> => {
      const quitLabel = isRestart ? tr('Uruchom ponownie') : tr('Zakończ mimo to');
      const steps: Array<{ applies: () => boolean; ask: () => Promise<boolean> }> = [
        { applies: hasTyped, ask: () => confirmQuitEdits(quitLabel) },
        { applies: () => databaseWork?.pending() === true, ask: () => databaseWork!.ask(quitLabel) },
        { applies: () => activeTransferCount() > 0, ask: () => confirmQuitTransfers(quitLabel) },
      ];
      for (const { applies, ask } of steps) {
        if (applies() && (!(await step(ask())) || question !== current)) return false;
      }
      const now = known ? await window.mc.updateBusy().then((busy) => busy.chat, () => work) : work;
      return question === current && step(confirmQuitWorking(now, known ?? new Set(), isRestart));
    };
    const decide = async (): Promise<'quit' | 'background' | 'cancel'> => {
      let known: ReadonlySet<string> | undefined;
      if (kind === 'close') {
        const working = workingAnywhere(work);
        known = new Set(working.map((w) => w.cellId));
        const choice = await step(askBackground(working, about!));
        if (choice !== 'quit' || question !== current) return choice ?? 'cancel';
      }
      return (await mayEnd(known)) ? 'quit' : 'cancel';
    };
    const answer = decide();
    window.mc.answerQuit('asking');
    void answer.catch(() => 'quit' as const).then((said) => {
      if (question !== current) return;
      question = null;
      window.mc.answerQuit(said);
    });
  });
}
