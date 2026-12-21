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
import { BusyRing } from '../Spinner';
import { OfflineContext } from './common';
import '../ssh/ssh.css';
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
  if (!connection) return <div data-testid={`db-tab-${tabId}`} data-kind="redis" className="redis-view"><div className="redis-center muted">{tr('To połączenie zostało usunięte')}</div></div>;
  const connected = session?.state === 'connected';
  // Once shown, the view stays mounted while its session reconnects or the key browser moves to another DB (unsaved edits, open
  // editors and the Pub/Sub detail survive; writes are disabled meanwhile). A login question or an ended session replaces it.
  if (connected) shownRef.current = tabId;
  const keepBody = shownRef.current === tabId && !prompt && !tabError;
  const offline = !connected;
  const readOnly = session?.readOnly ?? connection.readOnly;
  const phase = session && session.state === 'connecting' ? dbPhaseLabel(session.phase) : null;
  return (
    <div data-testid={`db-tab-${tabId}`} data-kind="redis" className="redis-view" style={{ ['--conn-color' as string]: groupColor ?? '#dc382d' }}>
      <header className="redis-bar">
        <span className="redis-conn-dot" aria-hidden="true" />
        <strong className="redis-conn-name">{connection.name}</strong>
        <span className="muted redis-endpoint" title={dbEndpoint(connection)}>{dbEndpoint(connection).replace(/\/\d+$/, '')}{connection.ssh ? ` ${tr('przez {host}', { host: sshLabel })}` : ''}</span>
        <span data-testid="redis-chip" className="redis-chip">DB {ref.db}</span>
        {session?.serverVersion && <span data-testid="redis-chip" className="redis-chip muted">{session.serverVersion}</span>}
        {session?.tls && <span data-testid="redis-chip" className="redis-chip">TLS</span>}
        {readOnly && <span data-testid="redis-chip" className="redis-chip warn" title={tr('Zapisy są wyłączone')}>{tr('tylko do odczytu')}</span>}
        {session?.reconnecting && <span data-testid="redis-chip" className="redis-chip warn">{tr('Ponowne łączenie ({n})…', { n: session.reconnecting })}</span>}
        <span className="grow" />
        <nav className="redis-views" aria-label={tr('Widoki Redis')}>
          {VIEWS.map((v) => (
            <button key={v} data-testid="redis-view-btn" className={`redis-view-btn ${v === ref.view ? 'on' : ''}`} aria-pressed={v === ref.view}
              onClick={() => { if (v !== ref.view) openRedisTab(ref.connectionId, v, ref.db); }}>{viewLabel(v)}</button>
          ))}
        </nav>
      </header>
      {(connected && sessionId) || keepBody
        ? <OfflineContext.Provider value={offline}><Suspense fallback={null}><Body view={ref.view} props={{ tabId, sessionId: sessionId ?? '', ref, readOnly }} /></Suspense></OfflineContext.Provider>
        : (
          <div className="redis-center">
            {prompt && sessionId ? <div data-testid="redis-card" className="redis-card login"><DbLogin sessionId={sessionId} /></div>
              : tabError ? (
                <div data-testid="redis-card" className="redis-card" role="alert">
                  <div data-testid="redis-card-title" className="redis-card-title">{tabError.closed ? tr('Rozłączono') : tr('Nie udało się połączyć')}</div>
                  {!tabError.closed && <p className="redis-error-text">{tabError.text}</p>}
                  <button className="btn small primary" onClick={() => reconnectTab(tabId)}>{tr('Połącz ponownie')}</button>
                </div>
              ) : <div className="muted redis-connecting" role="status"><BusyRing className="redis-ring" /> {phase ? tr(phase.key, phase.params) : tr('łączenie…')}</div>}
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
