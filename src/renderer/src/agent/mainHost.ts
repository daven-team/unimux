/** The chat in the main window: files open beside the grid, a sign-in in its own window, and the panels give way to the chat. */
import { providerSignInMethods, type ProviderId } from '../../../shared/providers';
import type { ProviderSignInMethod } from '../../../shared/providers.gen';
import { offerInstall } from '../actions';
import { openLocalFile, showTerminalTabs } from '../files';
import { errorText, tr } from '../i18n';
import { openModelPicker } from '../models/ModelPicker';
import { startProviderSignIn } from '../providers/signIn';
import { startProviderUpdate } from '../providers/updates';
import { openSettings } from '../settings/openSettings';
import { useAppMode } from '../shell/appModeActions';
import { revealWork } from '../shell/rightPanelStore';
import { useAccountActions } from '../shell/usageActions';
import { getS, toast, useStore } from '../store';
import { confirmTerminalLink } from '../terminalLinks';
import { openAside } from './aside/openAside';
import { archiveThreads, branchThread, openDraft, openThread, useSeenThreadId } from './agentUi';
import { setChatHost } from './chatHost';
import { withFirstSteps } from './firstSend';
import { withFolderTrust } from './folderTrust';
import { openMediaViewer } from './MediaViewer';
import { MessageMarks } from './message/MessageMarks';
import { messageItems } from './message/messageMenu';
import { useRevealed } from './message/reveal';
import { ProjectChip } from './ProjectChip';
import { lastFacts, readFacts, readFiles } from './projectFacts';
import { onSignIn } from './providerNews';
import { ReadMark } from './voice/ReadMark';
import { endTalk, startTalk } from './voice/talk';
import { VoiceBarPlace } from './voice/VoiceBarPlace';

/** Signs in, and calls `then` once when that worked, before the window closes. One the user gave up tells nothing, however they sign in later. */
function signInThen(el: HTMLElement, provider: ProviderId, methods: readonly ProviderSignInMethod[], then: () => void): void {
  startProviderSignIn(el, provider, methods, () => {
    const { modal } = useStore.getState().ui;
    const stop = (): void => {
      off();
      unwatch();
    };
    const off = onSignIn((signedIn) => {
      if (signedIn !== provider) return;
      stop();
      then();
    });
    const unwatch = useStore.subscribe(({ ui }) => { if (ui.modal !== modal) stop(); });
  });
}

const openPage = (provider: ProviderId): void => openSettings('providers', { provider });

async function update(provider: ProviderId): Promise<void> {
  const view = (await window.mc.providers.list().catch(() => [])).find(({ id }) => id === provider);
  // Its page says what holds the program, and how to update one that unimux cannot.
  if (!view?.updatable || await startProviderUpdate(provider, { from: view.version, to: view.latest }) === 'running') openPage(provider);
}

async function copyDiagnostics(threadId: string): Promise<void> {
  try {
    window.mc.clipboardWrite(await window.mc.chat.diagnostics(threadId));
    toast(tr('Skopiowano'));
  } catch (error) {
    toast(errorText(error instanceof Error ? error.message : String(error)), 'error');
  }
}

setChatHost({
  isSmall: false,
  openThread,
  openDraft,
  archive: (threadId) => archiveThreads([threadId]),
  branchThread,
  openFile: openLocalFile,
  openLink: confirmTerminalLink,
  openPicture: openMediaViewer,
  openModelPicker,
  fixProvider(from, fix, provider, then) {
    if (fix === 'install') return offerInstall(provider);
    if (fix === 'update') return void update(provider);
    const methods = providerSignInMethods(provider, getS().settings.customProviders);
    // A provider without a sign-in of ours has its settings page.
    if (methods.length > 0) signInThen(from, provider, methods, then);
    else openPage(provider);
  },
  withFirstSteps,
  withFolderTrust,
  Project: ProjectChip,
  openAside,
  messageItems,
  MessageMarks,
  ReadMark,
  useRevealed,
  startTalk,
  endTalk,
  TalkPlace: VoiceBarPlace,
  readFacts,
  readFiles,
  lastFacts,
  copyDiagnostics,
  useAccountSwitch() {
    const { makeMain, swapping } = useAccountActions();
    return { isBusy: swapping !== null, switchTo: (account) => void makeMain(account) };
  },
  useSeenThreadId,
  useIsTarget: () => useAppMode() === 'agent',
  bringForward(write, then) {
    // A page or the panel with the Library may be over this chat: the user sees where the text went.
    showTerminalTabs();
    write();
    revealWork(then);
  },
});
