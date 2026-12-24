/** The agents that a command from outside wakes (the waits of the unimux tools), for the Schedule page. */
import { useEffect, useState } from 'react';
import type { Wait } from '../../../shared/routines';
import { cardOwner, useOwnerNames, useOwnerThreads } from '../dashboard/owners';
import { tr as say, useI18n } from '../i18n';
import { toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Item } from '../ui/Item';
import { PanelList } from '../ui/Panel';

const DAY_MS = 86_400_000;

function clock(at: number, language: string): string {
  const time: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
  return at - Date.now() < DAY_MS
    ? new Date(at).toLocaleTimeString(language, time)
    : new Date(at).toLocaleString(language, { day: 'numeric', month: 'short', ...time });
}

const ownerOf = ({ owner }: Wait) =>
  ({ ownerKind: owner.kind, ownerId: owner.kind === 'cell' ? owner.cellId : owner.threadId });

/** Null until the first answer. */
function useOpenWaits(projectId: string | undefined): readonly Wait[] | null {
  const [waits, setWaits] = useState<readonly Wait[] | null>(null);
  useEffect(() => {
    let closed = false;
    const load = () => {
      window.mc.waits.list().then((list) => { if (!closed) setWaits(list); }, () => undefined);
    };
    const off = window.mc.on('waits:changed', load);
    load();
    return () => { closed = true; off(); };
  }, []);
  return waits && waits.filter((wait) => wait.status === 'open' && (projectId === undefined || wait.projectId === projectId));
}

function close(wait: Wait): void {
  window.mc.waits.close(wait.id).catch(() => toast(say('Nie udało się zakończyć czekania agenta.'), 'error'));
}

export function WaitsList({ projectId }: { projectId?: string }) {
  const { tr, language } = useI18n();
  const state = useStore((st) => st.s);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const waits = useOpenWaits(projectId);
  const threads = useOwnerThreads(waits?.map(ownerOf) ?? []);
  const nameOf = useOwnerNames(waits?.map(ownerOf) ?? []);
  if (!waits) return null;
  if (waits.length === 0) return <EmptyState testId="waits-list" title={tr('Żaden agent nie czeka na zdarzenie')} />;
  return (
    <PanelList testId="waits-list" ariaLabel={tr('Agenci czekający na zdarzenie')}>
      {waits.map((wait) => (
        <Item
          key={wait.id}
          testId={`wait-row-${wait.id}`}
          title={<span title={wait.name}>{wait.name}</span>}
          description={cardOwner(ownerOf(wait), state, sessionTitles, threads, tr, nameOf).label}
          meta={<span title={new Date(wait.timeoutAt).toLocaleString(language)}>{tr('Do {time}', { time: clock(wait.timeoutAt, language) })}</span>}
          actions={<Button size="sm" onClick={() => close(wait)}>{tr('Zamknij')}</Button>}
        />
      ))}
    </PanelList>
  );
}
