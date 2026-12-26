// A Redis tab of the top strip (1.0.0): the login of its session (DbLogin: SSH host key and password, the Redis password) and the
// view itself, which draws the head of the tab with what it adds.
import { lazy, Suspense, useEffect, useMemo, useRef } from 'react';
import { dbPhaseLabel } from '../../../../shared/db';
import type { RedisTabRef, RedisTabView as View } from '../../../../shared/redisView';
import { useFileStore } from '../../files';
import { useShownFileId } from '../../splitView';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { ensureTabSession, reconnectTab, tabSessionState, useRedisStore } from '../../redis/redisClient';
import { DbLogin } from '../db/DbLogin';
import { NoConnection } from '../db/NoConnection';
import { Button, Spinner } from '../../ui';
import { OfflineContext, RedisTabContext } from './common';
import { RedisHead } from './RedisHead';
import '../db/db.css';
import './redis.css';

const RedisKeyBrowser = lazy(() => import('./RedisKeyBrowser'));
const RedisConsole = lazy(() => import('./RedisConsole'));
const RedisPubSub = lazy(() => import('./RedisPubSub'));
const RedisServer = lazy(() => import('./RedisServer'));

export interface RedisViewProps { tabId: string; sessionId: string; ref: RedisTabRef; readOnly: boolean }

export function RedisTabView() {
  const { tr } = useI18n();
  const shownId = useShownFileId();
  const doc = useFileStore((s) => s.documents.find((d) => d.id === shownId && d.redis));
  const ref = doc?.redis;
  const tabId = doc?.id ?? '';
  const connection = useStore((s) => (ref ? s.s.dbConnections?.find((c) => c.id === ref.connectionId) : undefined));
  const session = useRedisStore((st) => tabSessionState(st, tabId));
  const sessionId = useRedisStore((st) => st.tabSessions[tabId]);
  const tabError = useRedisStore((st) => st.tabErrors[tabId]);
  const prompt = useRedisStore((st) => (sessionId ? st.prompts[sessionId] : undefined));
  const shownRef = useRef<string | null>(null);
  const context = useMemo(() => (ref ? { tabId, tab: ref } : null), [tabId, ref]);
  // A tab connects when it is shown (also after its session ended unexpectedly: then it waits for "connect again").
  useEffect(() => { if (tabId && connection && !sessionId && !tabError) void ensureTabSession(tabId); }, [tabId, connection, sessionId, tabError]);
  if (!doc || !ref) return null;
  if (!connection) return <div data-testid={`db-tab-${tabId}`} data-kind="redis" className="db-tab"><div className="db-middle"><h2>{tr('To połączenie zostało usunięte')}</h2></div></div>;
  const connected = session?.state === 'connected';
  // Once shown, the view stays mounted while its session reconnects (unsaved edits, open editors and the Pub/Sub detail survive;
  // writes are disabled meanwhile). A login question or an ended session replaces it.
  if (connected) shownRef.current = tabId;
  const keepBody = shownRef.current === tabId && !prompt && !tabError;
  const readOnly = session?.readOnly ?? connection.readOnly;
  const phase = session && session.state === 'connecting' ? dbPhaseLabel(session.phase) : null;
  const waiting = () => {
    if (prompt && sessionId) return <div data-testid="redis-card" className="db-tab-login"><DbLogin sessionId={sessionId} /></div>;
    if (tabError && !tabError.closed) return <NoConnection name={connection.name} error={tabError.text} onRetry={() => reconnectTab(tabId)} />;
    return (
      <div className="db-middle" role="status">
        {tabError
          ? <><h2>{tr('Rozłączono')}</h2><Button variant="primary" data-action="retry" onClick={() => reconnectTab(tabId)}>{tr('Połącz ponownie')}</Button></>
          : <span className="redis-connecting"><Spinner size={12} />{phase ? tr(phase.key, phase.params) : tr('Łączenie…')}</span>}
      </div>
    );
  };
  return (
    <div data-testid={`db-tab-${tabId}`} data-kind="redis" className="db-tab">
      <RedisTabContext.Provider value={context}>
        {(connected && sessionId) || keepBody
          ? <OfflineContext.Provider value={!connected}><Suspense fallback={<RedisHead />}><Body view={ref.view} props={{ tabId, sessionId: sessionId ?? '', ref, readOnly }} /></Suspense></OfflineContext.Provider>
          : <><RedisHead />{waiting()}</>}
      </RedisTabContext.Provider>
    </div>
  );
}

function Body({ view, props }: { view: View; props: RedisViewProps }) {
  switch (view) {
    case 'keys': return <RedisKeyBrowser key={props.tabId} {...props} />;
    case 'console': return <RedisConsole key={props.tabId} {...props} />;
    case 'pubsub': return <RedisPubSub key={props.tabId} {...props} />;
    case 'info': return <RedisServer key={props.tabId} {...props} />;
  }
}

export default RedisTabView;
