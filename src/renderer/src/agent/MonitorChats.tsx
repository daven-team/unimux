/** The agents of the chats in the Monitor panel: who it is, what it does now, and the way to its chat and to a stop. */
import { useEffect, useState } from 'react';
import type { ChatThread } from '../../../shared/chat';
import { chatThreadsOf, type MonitorCell } from '../../../shared/monitor';
import { MonitorBlock } from '../components/MonitorBlock';
import { useI18n } from '../i18n';
import { chooseAppMode } from '../shell/appModeActions';
import { toast, useStore } from '../store';
import { IconButton } from '../ui/IconButton';
import { MoreButton } from '../ui/MoreButton';
import { agentStatus, nameOfAgent, useDirectory } from './agentDirectory';
import { openThread } from './agentUi';
import { chatError } from './chatCall';
import { forgetStop, forgetStopAtRest, noteStop } from './stopping';
import { statusWord, useThreadTitle } from './threadMarks';
import { initThreadIndex, useThreads } from './threadIndex';

const ALL = { includeArchived: true } as const;
const hasTurn = (thread: ChatThread): boolean => thread.status === 'working' || thread.status === 'needsYou' || thread.status === 'starting' || thread.status === 'resuming';

export default function MonitorChats({ cells, onChanged }: { cells: readonly MonitorCell[]; onChanged: () => void }) {
  const { tr, errorText } = useI18n();
  const threads = useThreads(ALL);
  const projects = useStore((st) => st.s.projects);
  const titleOf = useThreadTitle();
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  useDirectory((d) => d.all); // the names come from there
  useEffect(() => { initThreadIndex().catch(() => undefined); }, []);

  const stop = async (thread: ChatThread) => {
    setStopping((now) => new Set(now).add(thread.id));
    noteStop(thread.id);
    const error = await chatError(() => window.mc.chat.interrupt(thread.id));
    if (error === null) forgetStopAtRest(thread.id);
    else {
      forgetStop(thread.id);
      toast(tr('Nie udało się zatrzymać agenta: {error}', { error: errorText(error) }), 'error');
    }
    setStopping((now) => new Set([...now].filter((id) => id !== thread.id)));
    onChanged();
  };
  /** One agent process can serve several chats: the one with something to say comes first. */
  const chatsOf = (cell: MonitorCell): ChatThread[] => {
    const ids = chatThreadsOf(cell.cellId) ?? [];
    const found = threads.filter((t) => ids.includes(t.id));
    return [...found.filter(hasTurn), ...found.filter((t) => !hasTurn(t))];
  };
  const aboutOf = (thread: ChatThread): string => {
    const word = statusWord(agentStatus([thread]), [thread]);
    return [word && tr(word), titleOf(thread), projects.find((p) => p.id === thread.projectId)?.name].filter(Boolean).join(' · ');
  };
  const itemsOf = (thread: ChatThread) => [
    { id: `open-${thread.id}`, label: tr('Otwórz czat'), icon: 'chat' as const, disabled: false, onSelect: () => { chooseAppMode('agent'); openThread(thread.id); } },
    ...(hasTurn(thread) ? [{ id: `stop-${thread.id}`, label: tr('Zatrzymaj'), icon: 'stop' as const, disabled: stopping.has(thread.id), onSelect: () => void stop(thread) }] : []),
  ];
  return cells.map((cell) => {
    const chats = chatsOf(cell);
    if (!chats.length) return null;
    const names = [...new Set(chats.map((t) => nameOfAgent(t.agentRef)))].join(', ');
    const several = chats.length > 1;
    return (
      <MonitorBlock
        key={cell.cellId}
        cell={cell}
        label={names}
        about={chats.map(aboutOf).join('\n')}
        ownerText={tr('Proces zostanie zamknięty od razu, bez zapisywania. Uruchomił go agent {name}.', { name: names })}
        failedText={tr('Nie zakończono procesu: już nie działa.')}
        // Its own process ends with its chat; what it started can be ended here.
        canEnd={(row) => row.pid !== cell.pid && row.depth > 0}
        onChanged={onChanged}
        actions={several ? <MoreButton size="sm" testId={`monitor-chats-${cell.pid}`} items={chats.flatMap((thread) => [{ header: titleOf(thread) }, ...itemsOf(thread)])} />
          : itemsOf(chats[0]).map(({ id, ...item }) => <IconButton key={id} size="sm" testId={`monitor-${id}`} disabled={item.disabled} icon={item.icon} label={item.label} onClick={item.onSelect} />)}
      />
    );
  });
}
