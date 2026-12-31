/** The small chat on the desktop: the conversation of the main window without the app around it. It raises no alerts and keeps
 *  its own drafts (agent/draftsPlace.ts); only the main window says which pictures of the drafts stay (agent/chatBoot.ts). */
import { createRoot } from 'react-dom/client';
import type { DeskChatOpen, DeskChatState } from '../../../shared/desk';
import { watchSpinners } from '../../../shared/spinSync';
import '../agent/chatPort';
import '../theme/fonts.css';
import '../theme/tokens.css';
import '../styles.css';
import '../components/statusStyles.css';
import '../agent/chatView.css';
import { holdAnswers, isAnswerHeld } from '../agent/cards/RequestCard';
import { useAgentUi } from '../agent/chatUi';
import { useContents } from '../agent/composerContent';
import { flushComposerDrafts } from '../agent/composerDrafts';
import { focusComposer } from '../agent/focusComposer';
import { useBegunCards } from '../agent/questionAnswer';
import { initThreadIndex } from '../agent/threadIndex';
import { useVoice } from '../agent/voice/voiceState';
import { chatWire, startChatWire } from '../agent/wire';
import { ErrorBoundary, WindowFallback } from '../components/ErrorBoundary';
import { installErrorReporting } from '../errorReport';
import { watchLongTasks } from '../longTasks';
import { loadLanguage, chosenLanguage } from '../i18n';
import { initProviderLimits } from '../shell/extraLimits';
import { ConfirmHost } from '../ui/ConfirmDialog';
import { closeMenu, ContextMenuHost } from '../ui/ContextMenu';
import { ToastHost } from '../ui/Toast';
import { TooltipHost } from '../ui/Tooltip';
import { isWindowShown, onWindowShown } from '../windowShown';
import { keepAnswers } from './smallAnswers';
import { SmallChat } from './SmallChatView';
import { keepStateReadOnly, noteAsked, readThread, sayAnew, sayNow, showOpened, takeState, useSmallChat } from './smallChat';
import './smallChatHost';
import './chat.css';

/** What the user pressed for the program they come from answers nothing here. */
const HOLD_MS = 600;

installErrorReporting();
watchLongTasks();
watchSpinners(document, requestAnimationFrame, onWindowShown);
keepStateReadOnly();

/** Only what the user can see of a chat counts as read. */
const watchShown = (): void => { void chatWire().setVisible(isWindowShown() ? readThread() : null); };

/** The languages of the chat are loaded before the first word is drawn. */
let taking: Promise<void> = Promise.resolve();
const take = (state: DeskChatState): Promise<void> => {
  taking = taking.catch(() => undefined).then(async () => {
    if (state.language) await loadLanguage(state.language).catch(() => undefined);
    takeState(state);
    document.documentElement.lang = state.language ?? chosenLanguage();
  });
  return taking;
};

function open(asked: DeskChatOpen): void {
  holdAnswers(HOLD_MS);
  closeMenu();
  showOpened(asked);
  requestAnimationFrame(focusComposer);
}

function close(): void {
  // The window has the keyboard again before this page hears what it opens with: until then nothing counts.
  holdAnswers(Infinity);
  closeMenu();
  flushComposerDrafts();
  sayAnew();
}

/** An Enter that was meant for the program before neither answers a card nor sends what stands in the field. */
function onEarlyEnter(e: KeyboardEvent): void {
  if (e.key !== 'Enter' || !isAnswerHeld()) return;
  e.preventDefault();
  e.stopPropagation();
}

/** What else than an own menu or dialog takes the Escape (`ui/layers.ts`): a card with the focus in it. */
function onEscape(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.repeat) return;
  e.preventDefault();
  void window.mc.desk.closeChat();
}

async function start(): Promise<void> {
  // An event that comes during the first read is newer than its answer, and opens only once everything here listens.
  let wanted: DeskChatOpen | null = null;
  let isRead = false;
  window.mc.on('desk:chatState', (state) => void take(state));
  window.mc.on('desk:chatOpen', (target, at, pinned, asked, quick) => {
    const opened = { target, at, pinned, asked, quick };
    wanted = opened;
    holdAnswers(Infinity);
    if (isRead) void taking.catch(() => undefined).then(() => open(opened));
  });
  onWindowShown((isShown) => {
    watchShown();
    if (!isShown) close();
  });
  document.addEventListener('keydown', onEarlyEnter, true);
  document.addEventListener('keydown', onEscape);
  void startChatWire();
  void initProviderLimits();
  const [state, before] = await Promise.all([window.mc.desk.chatState(), window.mc.desk.chatTarget(), initThreadIndex().catch(() => undefined)]);
  keepAnswers();
  await take(state);
  let read = readThread();
  const watchRead = (): void => { if (read !== (read = readThread())) watchShown(); };
  useAgentUi.subscribe(watchRead);
  useSmallChat.subscribe(watchRead);
  useContents.subscribe(noteAsked);
  useAgentUi.subscribe(sayNow);
  useSmallChat.subscribe(sayNow);
  useContents.subscribe(sayNow);
  useBegunCards.subscribe(sayNow);
  useVoice.subscribe(sayNow);
  for (const type of ['dragover', 'drop'] as const) {
    window.addEventListener(type, (e) => { if (!e.defaultPrevented && e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  }
  isRead = true;
  open(wanted ?? before ?? { target: { kind: 'newChat' }, at: 'dock', pinned: false, asked: 0, quick: false });
}

createRoot(document.getElementById('root')!).render(
  <>
    <ErrorBoundary name="window" fallback={() => <WindowFallback />}><SmallChat /></ErrorBoundary>
    <ContextMenuHost /><TooltipHost /><ConfirmHost /><ToastHost />
  </>,
);
start().catch((error: unknown) => console.error(error));
