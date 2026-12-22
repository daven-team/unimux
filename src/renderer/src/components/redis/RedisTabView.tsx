// A Redis tab of the top strip (1.0.0): the connection bar (colour, name, endpoint, DB, version, TLS, read-only, switching to the
// other views), the login of its session (DbLogin: SSH host key and password, the Redis password) and the view itself.
import { lazy, Suspense, useEffect, useRef } from 'react';
import { dbConnectionColor, dbEndpoint, dbPhaseLabel } from '../../../../shared/db';
import type { RedisTabRef, RedisTabView as View } from '../../../../shared/redisView';
import { useFileStore } from '../../files';
import { useShownFileId } from '../../splitView';
import { useI18n } from '../../i18n';
import { useStore } from '../../store';
import { ensureTabSession, openRedisTab, reconnectTab, tabSessionState, useRedisStore, viewLabel } from '../../redis/redisClient';
import { DbLogin } from '../db/DbLogin';
import { DB_KIND_COLORS } from '../../theme/brandColors';
import { Badge, Button, Card, EmptyState, SegmentedControl, Spinner } from '../../ui';
import { OfflineContext } from './common';
import './redis.css';

const RedisKeyBrowser = lazy(() => import('./RedisKeyBrowser'));
const RedisConsole = lazy(() => import('./RedisConsole'));
const RedisPubSub = lazy(() => import('./RedisPubSub'));
const RedisServer = lazy(() => import('./RedisServer'));

export interface RedisViewProps { tabId: string; sessionId: string; ref: RedisTabRef; readOnly: boolean }

const VIEWS: View[] = ['keys', 'console', 'pubsub', 'info'];

export function RedisTabView() {
  const { tr } = useI18n();
  const shownId = useShownFileId();
  const doc = useFileStore((s) => s.documents.find((d) => d.id === shownId && d.redis));
  const ref = doc?.redis;
  const tabId = doc?.id ?? '';
  const connection = useStore((s) => (ref ? s.s.dbConnections?.find((c) => c.id === ref.connectionId) : undefined));
  const groupColor = useStore((s) => (connection ? dbConnectionColor(s.s.dbGroupColors, connection) : undefined));
  const sshLabel = useStore((s) => (connection?.ssh ? s.s.sshHosts.find((h) => h.id === connection.ssh!.hostId)?.label ?? '?' : ''));
  const session = useRedisStore((st) => tabSessionState(st, tabId));
  const sessionId = useRedisStore((st) => st.tabSessions[tabId]);
  const tabError = useRedisStore((st) => st.tabErrors[tabId]);
  const prompt = useRedisStore((st) => (sessionId ? st.prompts[sessionId] : undefined));
  const shownRef = useRef<string | null>(null);
  // A tab connects when it is shown (also after its session ended unexpectedly: then it waits for "connect again").
  useEffect(() => { if (tabId && connection && !sessionId && !tabError) void ensureTabSession(tabId); }, [tabId, connection, sessionId, tabError]);
  if (!doc || !ref) return null;
  if (!connection) return <div data-testid={`db-tab-${tabId}`} data-kind="redis" className="redis-view"><EmptyState className="redis-fill" icon="database" title={tr('To połączenie zostało usunięte')} /></div>;
  const connected = session?.state === 'connected';
  // Once shown, the view stays mounted while its session reconnects or the key browser moves to another DB (unsaved edits, open
  // editors and the Pub/Sub detail survive; writes are disabled meanwhile). A login question or an ended session replaces it.
  if (connected) shownRef.current = tabId;
  const keepBody = shownRef.current === tabId && !prompt && !tabError;
  const offline = !connected;
  const readOnly = session?.readOnly ?? connection.readOnly;
  const phase = session && session.state === 'connecting' ? dbPhaseLabel(session.phase) : null;
  return (
    <div data-testid={`db-tab-${tabId}`} data-kind="redis" className="redis-view" style={{ ['--conn-color' as string]: groupColor ?? DB_KIND_COLORS.redis }}>
      <header className="redis-bar">
        <span className="redis-conn-dot" data-user-color="" aria-hidden="true" />
        <strong className="redis-conn-name">{connection.name}</strong>
        <span className="redis-dim redis-endpoint" title={dbEndpoint(connection)}>{dbEndpoint(connection).replace(/\/\d+$/, '')}{connection.ssh ? ` ${tr('przez {host}', { host: sshLabel })}` : ''}</span>
        <Badge testId="redis-chip">DB {ref.db}</Badge>
        {session?.serverVersion && <Badge testId="redis-chip">{session.serverVersion}</Badge>}
        {session?.tls && <Badge testId="redis-chip" tone="ok">TLS</Badge>}
        {readOnly && <Badge testId="redis-chip" tone="warning" title={tr('Zapisy są wyłączone')}>{tr('tylko do odczytu')}</Badge>}
        {session?.reconnecting && <Badge testId="redis-chip" tone="warning">{tr('Ponowne łączenie ({n})…', { n: session.reconnecting })}</Badge>}
        <span className="redis-grow" />
        <SegmentedControl size="sm" ariaLabel={tr('Widoki Redis')} value={ref.view} options={VIEWS.map((v) => ({ value: v, label: viewLabel(v), testId: 'redis-view-btn' }))}
          onChange={(v) => { openRedisTab(ref.connectionId, v, ref.db); }} />
      </header>
      {(connected && sessionId) || keepBody
        ? <OfflineContext.Provider value={offline}><Suspense fallback={null}><Body view={ref.view} props={{ tabId, sessionId: sessionId ?? '', ref, readOnly }} /></Suspense></OfflineContext.Provider>
        : (
          <div className="redis-center">
            {prompt && sessionId ? <Card testId="redis-card" className="redis-card"><DbLogin sessionId={sessionId} /></Card>
              : tabError ? (
                <Card testId="redis-card" className="redis-card" role="alert">
                  <div data-testid="redis-card-title" className="redis-card-title">{tabError.closed ? tr('Rozłączono') : tr('Nie udało się połączyć')}</div>
                  {!tabError.closed && <p className="redis-error-text">{tabError.text}</p>}
                  <Button variant="primary" size="sm" onClick={() => reconnectTab(tabId)}>{tr('Połącz ponownie')}</Button>
                </Card>
              ) : <div className="redis-dim redis-connecting" role="status"><Spinner size={12} /> {phase ? tr(phase.key, phase.params) : tr('łączenie…')}</div>}
          </div>
        )}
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
