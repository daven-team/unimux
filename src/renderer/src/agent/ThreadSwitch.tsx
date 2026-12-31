/** In the head of a chat: which one of its agent it is, and the way to the others. */
import type { ChatThread } from '../../../shared/chat';
import { byUrgency, hasNews, letters, listedChats, mainChatIn } from '../../../shared/chatList';
import { useI18n } from '../i18n';
import { openRailView } from '../shell/railView';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
import type { MenuItem } from '../ui/types';
import { agentStatus } from './agentDirectory';
import { openDraft, openThread, type DraftThread } from './agentUi';
import { listChannels } from './channelIndex';
import { useIsMainDraft } from './mainChat';
import { listThreads } from './threadIndex';
import { StatusMark, statusWord, useThreadTitle } from './threadMarks';

const MAX_THREADS = 8;

/** The threads of an agent to choose from: those with news first, and always the one on the screen. */
export function threadsToChoose(agentRef: string, shownId: string | null): ChatThread[] {
  const all = listedChats(listThreads({ agentRef }), listChannels()).filter((t) => !t.isMain || t.id === shownId);
  const first = [...all.filter(hasNews).sort(byUrgency), ...all.filter((t) => !hasNews(t))];
  const some = first.slice(0, MAX_THREADS);
  const shown = first.find((t) => t.id === shownId);
  return !shown || shown.isMain || some.includes(shown) ? some.filter((t) => !t.isMain) : [...some.slice(0, -1), shown];
}

export function ThreadSwitch({ thread, draft, project }: { thread?: ChatThread; draft?: DraftThread; project?: string | null }) {
  const { tr } = useI18n();
  const titleOf = useThreadTitle();
  const projects = useStore((st) => st.s.projects);
  const { agentRef, projectId } = (thread ?? draft)!;
  const isMainDraft = useIsMainDraft({ agentRef, projectId }) && !thread;
  // The main chat says so also with a name the user gave it.
  const name = thread ? titleOf(thread) : tr(isMainDraft ? 'Główny czat' : 'Nowy wątek');
  const main = thread?.isMain ? tr('Główny czat') : name;
  const shown = [main, name === main ? null : name, project].filter(Boolean).join(' · ');

  function items(): MenuItem[] {
    const main = mainChatIn(agentRef, projectId, listThreads({ agentRef }));
    const threads = threadsToChoose(agentRef, thread?.id ?? null);
    return [
      { id: 'main', label: tr('Główny czat'), checked: thread ? thread.id === main?.id : isMainDraft, testId: 'chat-switch-main', onSelect: () => (main ? openThread(main.id) : openDraft(agentRef, projectId)) },
      { separator: true },
      ...threads.map((t): MenuItem => {
        const status = agentStatus([t]);
        const word = status !== 'idle' ? statusWord(status, [t]) : null;
        const told = t.waitsForPlace ? tr('Czeka na wolne miejsce') : word ? tr(word) : letters(t) > 0 ? tr('Nieprzeczytane: {count}', { count: letters(t) }) : null;
        const isHere = t.id === thread?.id;
        return {
          id: t.id, label: titleOf(t), checked: isHere || undefined, testId: `chat-switch-${t.id}`, onSelect: () => openThread(t.id),
          description: [told, t.projectId === projectId ? null : projects.find((p) => p.id === t.projectId)?.name].filter(Boolean).join(' · ') || undefined,
          media: status === 'idle' ? undefined : <StatusMark status={status} threads={[t]} isSaid />,
        };
      }),
      ...(threads.length > 0 ? [{ separator: true } as const] : []),
      // Without a main chat the empty one is that, and it is the first row.
      ...(main ? [{ id: 'new', label: tr('Nowy wątek'), icon: 'chat-plus', testId: 'chat-switch-new', onSelect: () => openDraft(agentRef, projectId) } satisfies MenuItem] : []),
      { id: 'all', label: tr('Wszystkie wątki'), testId: 'chat-switch-all', onSelect: () => openRailView('threads') },
    ];
  }

  return (
    <Button
      variant="ghost" size="sm" inline iconRight="chevron-down" className="chat-switch" title={shown} aria-haspopup="menu"
      aria-label={shown} testId="chat-switch" onClick={(e) => openMenuAt(e.currentTarget, items(), { label: tr('Wątki') })}
    >
      {shown}
    </Button>
  );
}
