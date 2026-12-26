// The one head of a Redis tab: whose DB it is, its keys or its console, the search and what the view adds. The rest waits in
// "...": Pub/Sub, the server and what is known about the connection. A lost connection is one line under it.
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import type { RedisTabView } from '../../../../shared/redisView';
import { useI18n } from '../../i18n';
import { openRedisTab, tabSessionState, useRedisStore, viewLabel } from '../../redis/redisClient';
import { useStore } from '../../store';
import { Icon, SegmentedControl, Spinner } from '../../ui';
import type { MenuItem } from '../../ui/types';
import { WorkHead, type WorkHeadProps } from '../../ui/WorkHead';
import { ConnectionInfo } from '../db/DbTabHead';
import { DbKindIcon } from '../db/DbKindIcon';
import { RedisTabContext, useOffline } from './common';

/** Below it a filter of the head is a button, and the switch between the keys and the console goes into "...". */
const NARROW = 560;

function useIsNarrow() {
  const ref = useRef<HTMLDivElement>(null);
  const [isNarrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setNarrow(el.clientWidth > 0 && el.clientWidth < NARROW);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, isNarrow] as const;
}

export function RedisHead({ more = [], children, ...rest }: Pick<WorkHeadProps, 'filter' | 'action' | 'children'> & { more?: readonly MenuItem[] }) {
  const { tr } = useI18n();
  const { tabId, tab } = useContext(RedisTabContext)!;
  const isOffline = useOffline();
  const connection = useStore((st) => st.s.dbConnections.find((c) => c.id === tab.connectionId));
  const session = useRedisStore((st) => tabSessionState(st, tabId));
  const [isInfoOpen, setInfoOpen] = useState(false);
  const [head, isNarrow] = useIsNarrow();
  const isReadOnly = session?.readOnly ?? connection?.readOnly;
  const go = (view: RedisTabView) => { openRedisTab(tab.connectionId, view, tab.db); };
  const isOnDb = tab.view === 'keys' || tab.view === 'console';
  const label = (view: RedisTabView) => (view === 'keys' ? tr('Klucze') : viewLabel(view));
  const name = connection?.name ?? '';
  const others = (['keys', 'console', 'pubsub', 'info'] as const).filter((view) => view !== tab.view && (isNarrow || !isOnDb || view === 'pubsub' || view === 'info'));
  return (
    <>
      <WorkHead
        ref={head} testId="redis-head" mark={<DbKindIcon kind="redis" />}
        path={isOnDb ? [name, `db${tab.db}`] : [{ label: name, onClick: () => go('keys') }, label(tab.view)]}
        state={isReadOnly ? <span className="db-head-state" data-testid="redis-ro"><span title={tr('Zapisy są wyłączone')}><Icon name="lock" size={14} />{tr('Tylko odczyt')}</span></span> : undefined}
        more={[
          ...more, ...(more.length ? [{ separator: true } as const] : []),
          ...others.map((view) => ({ id: `redis-${view}`, label: label(view), onSelect: () => go(view) })),
          { id: 'connection-info', label: tr('Informacje o połączeniu'), onSelect: () => setInfoOpen(true) },
        ]}
        moreTestId="redis-more"
        {...rest}
      >
        {isOnDb && !isNarrow && (
          <SegmentedControl size="sm" ariaLabel={tr('Widoki Redis')} value={tab.view} onChange={go}
            options={(['keys', 'console'] as RedisTabView[]).map((view) => ({ value: view, label: label(view), testId: 'redis-view-btn' }))} />
        )}
        {children}
      </WorkHead>
      {isOffline && <p className="redis-line" role="status" data-testid="redis-reconnecting"><Spinner size={12} />{isReadOnly ? tr('Łączę ponownie…') : tr('Łączę ponownie, zapis czeka')}</p>}
      {isInfoOpen && connection && <ConnectionInfo connection={connection} session={session} onClose={() => setInfoOpen(false)} />}
    </>
  );
}
