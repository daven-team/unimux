// The one head of a Redis tab: whose DB it is, its keys or its console, the search and what the view adds. The rest waits in
// "...": Pub/Sub, the server and what is known about the connection. A lost connection is one line under it.
import { useContext, useState } from 'react';
import type { RedisTabView } from '../../../../shared/redisView';
import { useI18n } from '../../i18n';
import { openRedisTab, tabSessionState, useRedisStore, viewLabel } from '../../redis/redisClient';
import { useRedisDrafts } from '../../redis/redisDrafts';
import { useStore } from '../../store';
import { Icon, SegmentedControl, Spinner } from '../../ui';
import type { MenuItem } from '../../ui/types';
import { useIsNarrow } from '../../ui/useIsNarrow';
import { WorkHead, type WorkHeadProps } from '../../ui/WorkHead';
import { ConnectionInfo } from '../db/DbTabHead';
import { DbKindIcon } from '../db/DbKindIcon';
import { RedisTabContext, useOffline } from './common';

export function RedisHead({ more = [], children, ...rest }: Pick<WorkHeadProps, 'filter' | 'action' | 'children'> & { more?: readonly MenuItem[] }) {
  const { tr } = useI18n();
  const { tabId, tab } = useContext(RedisTabContext)!;
  const isOffline = useOffline();
  const connection = useStore((st) => st.s.dbConnections.find((c) => c.id === tab.connectionId));
  const session = useRedisStore((st) => tabSessionState(st, tabId));
  const [isInfoOpen, setInfoOpen] = useState(false);
  const hasDrafts = useRedisDrafts((st) => Object.keys(st.drafts[tabId] ?? {}).length > 0);
  // In a narrow work the switch between the keys and the console goes into "...".
  const [head, isNarrow] = useIsNarrow<HTMLDivElement>();
  const isReadOnly = session?.readOnly ?? connection?.readOnly;
  const go = (view: RedisTabView) => { openRedisTab(tab.connectionId, view, tab.db); };
  const isOnDb = tab.view === 'keys' || tab.view === 'console';
  const name = connection?.name ?? '';
  const others = (['keys', 'console', 'pubsub', 'info'] as const).filter((view) => view !== tab.view && (isNarrow || !isOnDb || view === 'pubsub' || view === 'info'));
  return (
    <>
      <WorkHead
        ref={head} testId="redis-head" mark={<DbKindIcon kind="redis" />}
        path={isOnDb ? [name, `db${tab.db}`] : [{ label: name, onClick: () => go('keys') }, viewLabel(tab.view)]}
        state={isReadOnly ? <span className="db-head-state" data-testid="redis-ro"><span title={tr('Zapisy są wyłączone')}><Icon name="lock" size={14} />{tr('Tylko odczyt')}</span></span> : undefined}
        more={[
          ...more, ...(more.length ? [{ separator: true } as const] : []),
          ...others.map((view) => ({ id: `redis-${view}`, label: viewLabel(view), onSelect: () => go(view) })),
          { id: 'connection-info', label: tr('Informacje o połączeniu'), onSelect: () => setInfoOpen(true) },
        ]}
        moreTestId="redis-more"
        {...rest}
      >
        {isOnDb && !isNarrow && (
          <SegmentedControl size="sm" ariaLabel={tr('Widoki Redis')} value={tab.view} onChange={go}
            options={(['keys', 'console'] as RedisTabView[]).map((view) => ({ value: view, label: viewLabel(view), testId: 'redis-view-btn' }))} />
        )}
        {children}
      </WorkHead>
      {isOffline && <p className="redis-line" role="status" data-testid="redis-reconnecting"><Spinner size={12} />{hasDrafts ? tr('Łączę ponownie, zmiany są zachowane') : tr('Łączę ponownie…')}</p>}
      {isInfoOpen && connection && <ConnectionInfo connection={connection} session={session} onClose={() => setInfoOpen(false)} />}
    </>
  );
}
