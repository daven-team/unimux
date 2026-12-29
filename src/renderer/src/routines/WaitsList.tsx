/** The agents that a command from outside wakes (the waits of the unimux tools), at the end of the page of the automations. */
import { useEffect, useMemo, useState } from 'react';
import type { Wait } from '../../../shared/routines';
import { cardOwner, useOwnerNames, useOwnerThreads } from '../dashboard/owners';
import { tr as say, useI18n } from '../i18n';
import { toast, useStore } from '../store';
import { Button } from '../ui/Button';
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
export function useOpenWaits(): readonly Wait[] | null {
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
  return useMemo(() => waits && waits.filter((wait) => wait.status === 'open'), [waits]);
}

function close(wait: Wait): void {
  window.mc.waits.close(wait.id).catch(() => toast(say('Nie udało się zakończyć czekania agenta.'), 'error'));
}

/** Nothing without any. */
export function WaitsList({ waits }: { waits: readonly Wait[] | null }) {
  const { tr, language } = useI18n();
  const state = useStore((st) => st.s);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const threads = useOwnerThreads(waits?.map(ownerOf) ?? []);
  const nameOf = useOwnerNames(waits?.map(ownerOf) ?? []);
  if (!waits?.length) return null;
  return (
    <section className="automation-group">
    <h2 className="ui-page__part automation-group__title">{tr('Czekają na zdarzenie')}</h2>
      <PanelList testId="waits-list" ariaLabel={tr('Czekają na zdarzenie')}>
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
    </section>
  );
}
