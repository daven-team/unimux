/** The quick question: a small field over whatever program is in front. With the first message it is the ordinary
 *  small chat, with the main chat of the agent. */
import { useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import { agentLabel } from '../../../shared/agentNames';
import type { ChatThread } from '../../../shared/chat';
import { AgentAvatar } from '../agent/AgentAvatar';
import { listAgents, type AgentSummary } from '../agent/agentDirectory';
import { useAgentUi } from '../agent/chatUi';
import { draftKey } from '../agent/composerContent';
import { candidateNeeds } from '../agent/newChatWith';
import { askScreen } from '../agent/screenPicture';
import { useThread } from '../agent/threadIndex';
import { useVoice } from '../agent/voice/voiceState';
import { useFeature } from '../features';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
import { IconButton } from '../ui/IconButton';
import { useHasLayer } from '../ui/layers';
import { subscribeToasts, toastRows } from '../ui/Toast';
import type { MenuItem } from '../ui/types';
import { agentRows, askOther, isAsking, useSmallChat } from './smallChat';
import { CloseButton, FullAccess } from './SmallChatHead';

/** A menu or a dialog has this much room below the field, a message of the app so much. */
const MENU_ROOM = 280;
const TOAST_ROOM = 72;

/** `isAsking` of smallChat.ts for a component. */
export function useIsAsking(): boolean {
  useSmallChat((c) => c.isQuick);
  useThread(useAgentUi((ui) => ui.visibleThreadId));
  useAgentUi((ui) => ui.draft);
  return isAsking();
}

/** Tells the window how high the page is, as long as only the field stands there. */
export function useTall(isLow: boolean): RefObject<HTMLElement | null> {
  const page = useRef<HTMLElement>(null);
  const hasLayer = useHasLayer();
  const hasToast = useSyncExternalStore(subscribeToasts, () => toastRows().length > 0);
  useLayoutEffect(() => {
    const node = page.current;
    if (!isLow || !node) return undefined;
    const room = hasLayer ? MENU_ROOM : hasToast ? TOAST_ROOM : 0;
    const measure = (): void => useSmallChat.setState({ tall: Math.ceil(node.offsetHeight) + room });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [isLow, hasLayer, hasToast]);
  return page;
}

export function QuickHead({ agent, thread, projectId }: { agent: AgentSummary; thread: ChatThread | null; projectId: string | null }) {
  const { tr } = useI18n();
  const draft = useAgentUi((ui) => ui.draft);
  const key = thread?.id ?? (draft ? draftKey(draft) : '');
  const project = useSmallChat((c) => c.state?.projects.find((p) => p.id === projectId)?.name);
  const isDictated = useVoice((voice) => voice.dictation === key);
  const hasScreen = useFeature('screenPicture');
  const name = agentLabel(agent, listAgents(), tr);
  const who = project ? `${name} · ${project}` : name;
  const agentMenu = (): MenuItem[] => agentRows().map((one): MenuItem => {
    const needs = candidateNeeds(one);
    return {
      id: one.agentRef, label: agentLabel(one, listAgents(), tr), description: needs && tr(needs), checked: one.agentRef === agent.agentRef || undefined,
      media: <AgentAvatar agent={one} size="sm" mood={one.ready ? 'idle' : 'asleep'} />, testId: `quick-agent-${one.agentRef}`, onSelect: () => void askOther(one.agentRef),
    };
  });
  return (
    <header className="small-chat__head quick-ask" data-testid="quick-ask">
      <h1 className="sr-only">{tr('Szybkie pytanie')}</h1>
      <Button
        variant="ghost" size="sm" iconRight="chevron-down" className="quick-ask__who" title={who} aria-label={`${tr('Zmień agenta')}: ${who}`} aria-haspopup="menu"
        disabled={isDictated} testId="quick-ask-agent" onClick={(e) => openMenuAt(e.currentTarget, agentMenu(), { label: tr('Zmień agenta') })}
      >
        <AgentAvatar agent={agent} size="sm" mood={agent.ready ? 'idle' : 'asleep'} />
        <span className="quick-ask__name">{name}</span>
        {project && <span className="quick-ask__project">{project}</span>}
      </Button>
      <FullAccess agent={agent} thread={thread} />
      <span className="quick-ask__gap" />
      {hasScreen && <IconButton icon="capture" label={tr('Zapytaj o zawartość ekranu')} testId="quick-ask-screen" onClick={() => void askScreen(key)} />}
      <CloseButton />
    </header>
  );
}
