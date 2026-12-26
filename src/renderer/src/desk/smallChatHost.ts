/** The chat in the small window on the desktop: it has no files, no settings and no sign-in, so what needs them opens in the main window. */
import { useSyncExternalStore } from 'react';
import { isLocalLink } from '../../../shared/linkTrust';
import { createTerminalLinkOpener } from '../../../shared/terminalLinks';
import { setChatHost } from '../agent/chatHost';
import { useAgentUi } from '../agent/chatUi';
import { contentOf } from '../agent/composerContent';
import { NOT_NOW } from '../agent/firstSendCards';
import { tr } from '../i18n';
import { toast } from '../store';
import { requestConfirm } from '../ui/ConfirmDialog';
import { isWindowShown, onWindowShown } from '../windowShown';
import { openInMain, openShownInMain, placeOf, sendInMain, show, shownKey, toMain, useSmallChat } from './smallChat';

const openLink = createTerminalLinkOpener({
  isBusy: () => false,
  invalid: () => toast(tr('Nieobsługiwany adres linku.'), 'error'),
  confirm: async (address) => isLocalLink(address) || requestConfirm({ title: tr('Otworzyć link w przeglądarce?'), message: address, confirmLabel: tr('Otwórz') }),
  open: (address) => window.mc.openExternal(address),
});

setChatHost({
  isSmall: true,
  openThread: (threadId) => show({ kind: 'thread', threadId }),
  openDraft: (agentRef, projectId) => show({ kind: 'newChat', agentRef, projectId }),
  // A branch opens at its place in the chat it leaves.
  branchThread: (threadId) => toMain({ kind: 'thread', threadId }, threadId),
  openFile: async (path) => {
    const threadId = useAgentUi.getState().visibleThreadId;
    if (threadId) await toMain({ kind: 'file', threadId, path }, threadId);
  },
  openLink,
  openOutside: (threadId, address) => toMain({ kind: 'link', threadId, address }, threadId),
  openPicture: openShownInMain,
  openModelPicker: (threadId) => void toMain({ kind: 'model', threadId }, threadId),
  fixProvider(_from, fix, provider) {
    const key = shownKey();
    if (key !== null) void toMain({ kind: 'fix', fix, provider, at: placeOf(key) }, key);
  },
  async withFirstSteps({ key, provider }, call) {
    // A folder nobody trusts yet is refused by the service itself.
    if (provider !== 'claude' || !useSmallChat.getState().state?.noticeDue) return call();
    void sendInMain(key);
    return NOT_NOW;
  },
  withFolderTrust: (call) => call(),
  toMain: (key, goes) => ({ label: tr('Otwórz w głównym oknie'), testId: 'chat-to-main', loading: contentOf(key).leaving !== undefined, onClick: () => void openInMain(key, goes) }),
  useSeenThreadId() {
    const isShown = useSyncExternalStore(onWindowShown, isWindowShown);
    return useAgentUi((ui) => (isShown ? ui.visibleThreadId : null));
  },
  useIsTarget: () => true,
  bringForward(write, then) {
    write();
    then();
  },
});
