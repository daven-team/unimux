// The server views of a Redis tab (1.0.0): INFO as readable groups (summary, memory, clients, keyspace, replication,
// persistence, stats, then the other sections), the SLOWLOG list and the CLIENT LIST table; refresh.
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { parseRedisKeyspace, redisDataDisplay, type RedisClientInfo, type RedisInfoSection, type RedisSlowlogEntry } from '../../../../shared/dbRedis';
import { formatBytes, formatTtl, formatUptime, hitRatio, infoGroups, infoValue } from '../../../../shared/redisView';
import { useI18n } from '../../i18n';
import { onForgetTab, resultText, withTab } from '../../redis/redisClient';
import { Button, SegmentedControl, Skeleton } from '../../ui';
import { Facts } from '../../ui/Facts';
import { FootBar } from '../../ui/FootBar';
import { Problem } from '../../ui/Problem';
import { RedisHead } from './RedisHead';
import type { RedisViewProps } from './RedisTabView';

type Section = 'info' | 'slowlog' | 'clients';
interface ServerData { info: RedisInfoSection[] | null; slowlog: RedisSlowlogEntry[] | null; clients: RedisClientInfo[] | null; error: string | null; loading: boolean; at: number | null }
const empty: ServerData = { info: null, slowlog: null, clients: null, error: null, loading: false, at: null };
const useServer = create<Record<string, ServerData>>(() => ({}));
const patch = (tabId: string, p: Partial<ServerData>) => useServer.setState((st) => ({ [tabId]: { ...(st[tabId] ?? empty), ...p } }));
onForgetTab((tabId) => useServer.setState((st) => { const next = { ...st }; delete next[tabId]; return next; }, true));

async function load(tabId: string): Promise<void> {
  patch(tabId, { loading: true, error: null });
  const info = await withTab(tabId, (sid) => window.mc.db.redis.info(sid));
  const slowlog = await withTab(tabId, (sid) => window.mc.db.redis.slowlog(sid, 128));
  const clients = await withTab(tabId, (sid) => window.mc.db.redis.clients(sid));
  const firstError = [info, slowlog, clients].find((r) => !r.ok);
  patch(tabId, {
    loading: false, at: Date.now(), error: firstError && !firstError.ok ? resultText(firstError) : null,
    info: info.ok ? info.value : null, slowlog: slowlog.ok ? slowlog.value : null, clients: clients.ok ? clients.value : null,
  });
}

const CLIENT_COLUMNS = ['id', 'addr', 'name', 'db', 'cmd', 'age', 'idle', 'flags', 'user'];

export default function RedisServer({ tabId }: RedisViewProps) {
  const { tr, language } = useI18n();
  const data = useServer((st) => st[tabId]) ?? empty;
  const [section, setSection] = useState<Section>('info');
  const [showOther, setShowOther] = useState(false);
  useEffect(() => { if (!data.at && !data.loading) void load(tabId); }, [tabId]); // eslint-disable-line react-hooks/exhaustive-deps
  const info = data.info ?? [];
  const groups = infoGroups(info);
  const keyspace = parseRedisKeyspace(info);
  const totalKeys = keyspace.reduce((n, d) => n + d.keys, 0);
  const ratio = hitRatio(info);
  const used = Number(infoValue(info, 'used_memory'));
  const summary: Array<[string, string]> = [
    [tr('Wersja'), infoValue(info, 'redis_version') ?? infoValue(info, 'valkey_version') ?? '?'],
    [tr('Tryb'), infoValue(info, 'redis_mode') ?? '-'],
    [tr('Czas działania'), formatUptime(infoValue(info, 'uptime_in_seconds')) ?? '-'],
    [tr('Klienci'), infoValue(info, 'connected_clients') ?? '-'],
    [tr('Pamięć'), Number.isFinite(used) ? formatBytes(used) : infoValue(info, 'used_memory_human') ?? '-'],
    [tr('Klucze'), totalKeys.toLocaleString()],
    [tr('Operacje/s'), infoValue(info, 'instantaneous_ops_per_sec') ?? '-'],
    [tr('Trafienia'), ratio === null ? '-' : `${ratio}%`],
  ];
  const sectionName = (name: string) => ({ Memory: tr('Pamięć'), Clients: tr('Klienci'), Keyspace: tr('Bazy i klucze'), Replication: tr('Replikacja'), Persistence: tr('Trwałość'), Stats: tr('Statystyki') } as Record<string, string>)[name] ?? name;
  return (
    <div data-testid="redis-server" className="redis-server" onKeyDown={(e) => { if (e.key === 'F5') { e.preventDefault(); void load(tabId); } }}>
      <RedisHead more={[{ id: 'refresh', label: tr('Odśwież'), shortcut: 'F5', disabled: data.loading, onSelect: () => void load(tabId) }]} />
      <SegmentedControl tabs testId="redis-seg" className="redis-tabs" ariaLabel={tr('Widoki serwera')} value={section} onChange={setSection} options={[
        { value: 'info', label: tr('Informacje') },
        { value: 'slowlog', label: tr('Wolne polecenia'), badge: data.slowlog?.length },
        { value: 'clients', label: tr('Klienci'), badge: data.clients?.length },
      ]} />
      {data.error && <Problem className="db-problem" action={{ id: 'retry', label: tr('Spróbuj ponownie'), onClick: () => void load(tabId) }}>{data.error}</Problem>}
      <div className="redis-server-body">
        {section === 'info' && (data.info ? <>
          <Facts items={summary.map(([label, value]) => ({ label, value: value === '-' ? undefined : value }))} />
          <div className="redis-info-grid">
            {groups.main.map((s) => (s.name.toLowerCase() === 'keyspace' ? <KeyspaceSection key={s.name} title={sectionName(s.name)} section={s} /> : <InfoSection key={s.name} title={sectionName(s.name)} section={s} />))}
            {showOther && groups.other.map((s) => <InfoSection key={s.name} title={s.name || '-'} section={s} />)}
          </div>
          {groups.other.length > 0 && <Button className="redis-other-toggle" variant="ghost" size="sm" onClick={() => setShowOther(!showOther)}>{showOther ? tr('Ukryj pozostałe sekcje') : tr('Pokaż pozostałe sekcje ({count})', { count: groups.other.length })}</Button>}
        </> : data.loading && <Skeleton lines={6} />)}
        {section === 'slowlog' && data.slowlog && (
          data.slowlog.length ? (
            <table data-testid="redis-table" className="redis-table">
              <thead><tr><th>#</th><th>{tr('Czas')}</th><th className="num">{tr('Trwanie')}</th><th>{tr('Polecenie')}</th><th>{tr('Klient')}</th></tr></thead>
              <tbody>{data.slowlog.map((e) => (
                <tr key={e.id}>
                  <td className="num redis-dim">{e.id}</td>
                  <td className="redis-dim">{new Date(e.time * 1000).toLocaleString()}</td>
                  <td className="num">{e.durationUs >= 1000 ? `${(e.durationUs / 1000).toFixed(1)} ms` : `${e.durationUs} µs`}</td>
                  <td className="redis-mono">{e.args.map(redisDataDisplay).join(' ')}</td>
                  <td className="redis-dim">{[e.client, e.clientName].filter(Boolean).join(' ')}</td>
                </tr>
              ))}</tbody>
            </table>
          ) : <p className="redis-none">{tr('Brak wolnych poleceń')}</p>
        )}
        {section === 'clients' && data.clients && (
          data.clients.length ? (
            <table data-testid="redis-table" className="redis-table">
              <thead><tr>{CLIENT_COLUMNS.map((c) => <th key={c} className={c === 'age' || c === 'idle' || c === 'id' ? 'num' : ''}>{c}</th>)}</tr></thead>
              <tbody>{data.clients.map((c, i) => <tr key={c.id ?? i}>{CLIENT_COLUMNS.map((col) => <td key={col} className={col === 'age' || col === 'idle' || col === 'id' ? 'num' : col === 'cmd' ? 'redis-mono' : ''}>{c[col] ?? ''}</td>)}</tr>)}</tbody>
            </table>
          ) : <p className="redis-none">{tr('Brak danych')}</p>
        )}
      </div>
      <FootBar testId="redis-foot" count={data.at && tr('Odczytano {time}', { time: new Date(data.at).toLocaleTimeString(language) })} />
    </div>
  );
}

/** INFO keyspace as a table: DB, keys, keys with an expiry, average TTL. */
function KeyspaceSection({ title, section }: { title: string; section: RedisInfoSection }) {
  const { tr } = useI18n();
  const dbs = parseRedisKeyspace([section]);
  return (
    <section data-testid="redis-info-card" className="redis-info">
      <h3>{title}</h3>
      {dbs.length ? (
        <table data-testid="redis-table" className="redis-table">
          <thead><tr><th>DB</th><th className="num">{tr('Klucze')}</th><th className="num">{tr('Z wygaśnięciem')}</th><th className="num">{tr('Średni TTL')}</th></tr></thead>
          <tbody>{dbs.map((d) => <tr key={d.index}><td>db{d.index}</td><td className="num">{d.keys.toLocaleString()}</td><td className="num">{d.expires.toLocaleString()}</td><td className="num">{d.avgTtlMs ? formatTtl(d.avgTtlMs) : '-'}</td></tr>)}</tbody>
        </table>
      ) : <p className="redis-dim">{tr('Brak kluczy')}</p>}
    </section>
  );
}

function InfoSection({ title, section }: { title: string; section: RedisInfoSection }) {
  return (
    <section data-testid="redis-info-card" className="redis-info">
      <h3>{title}</h3>
      <Facts longNames items={section.entries.map(([label, value]) => ({ label, value }))} />
    </section>
  );
}
