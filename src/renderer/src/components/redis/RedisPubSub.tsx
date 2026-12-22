// The Pub/Sub tab (1.0.0): subscribe to channels and patterns (chips to remove them), the live message list (time, channel,
// pattern, payload; JSON pretty view and a binary marker in the detail), pause, clear, filter, the count of dropped messages
// and a publish form. Messages keep arriving while another tab is in front (redisClient keeps them).
import { useEffect, useMemo, useState } from 'react';
import { isBinaryData, redisDataDisplay, redisDataKey, type RedisData } from '../../../../shared/dbRedis';
import { clockTime, formatBytes, formatJson, hexDump, isJsonText, messageMatches, type RedisPubSubRow } from '../../../../shared/redisView';
import { useI18n } from '../../i18n';
import { toast } from '../../store';
import { pubsubOf, resultText, setPaused, updatePubSub, useRedisStore, withTab } from '../../redis/redisClient';
import { Badge, Button, Checkbox, IconButton, Input, SearchField } from '../../ui';
import { DataText, preview, VirtualList } from './common';
import type { RedisViewProps } from './RedisTabView';

export default function RedisPubSub({ tabId, sessionId, readOnly }: RedisViewProps) {
  const { tr } = useI18n();
  const ps = useRedisStore((st) => pubsubOf(st, sessionId));
  const [target, setTarget] = useState('');
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [channel, setChannel] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    void withTab(tabId, (sid) => window.mc.db.redis.pubsubState(sid)).then((r) => { if (r.ok) updatePubSub(sessionId, () => ({ state: r.value })); });
  }, [tabId, sessionId]);
  const messages = ps?.messages ?? [];
  const shown = useMemo(() => {
    const list = filter.trim() ? messages.filter((m) => messageMatches(m, filter)) : messages;
    return [...list].reverse(); // newest on top
  }, [messages, filter]);
  const current = shown.find((m) => m.seq === selected);
  const state = ps?.state;
  const subscribe = async (kind: 'channels' | 'patterns') => {
    const name = target.trim();
    if (!name) return;
    const r = await withTab(tabId, (sid) => window.mc.db.redis.subscribe(sid, { [kind]: [name] }));
    if (!r.ok) { toast(resultText(r), 'error'); return; }
    updatePubSub(sessionId, () => ({ state: r.value }));
    // Something typed meanwhile stays in the field.
    setTarget((t) => (t.trim() === name ? '' : t));
  };
  const unsubscribe = async (kind: 'channels' | 'patterns', name: RedisData) => {
    const r = await withTab(tabId, (sid) => window.mc.db.redis.unsubscribe(sid, { [kind]: [name] }));
    if (!r.ok) { toast(resultText(r), 'error'); return; }
    updatePubSub(sessionId, () => ({ state: r.value }));
  };
  const publish = async () => {
    if (!channel) return;
    const r = await withTab(tabId, (sid) => window.mc.db.redis.publish(sid, channel, message));
    if (!r.ok) { toast(resultText(r), 'error'); return; }
    toast(tr('Wysłano. Odbiorców: {count}', { count: r.value }));
  };
  const stateText = !state || state.state === 'idle' ? tr('brak subskrypcji') : state.state === 'ready' ? tr('nasłuchiwanie')
    : state.state === 'connecting' ? (state.reconnect ? tr('Ponowne łączenie ({n})…', { n: state.reconnect }) : tr('łączenie…')) : tr('zamknięte');
  const dropped = Math.max(ps?.dropped ?? 0, state?.dropped ?? 0);
  return (
    <div data-testid="redis-pubsub" className="redis-pubsub">
      <div className="redis-toolbar">
        <Input testId="redis-sub-input" className="redis-sub-input" value={target} placeholder={tr('Kanał lub wzorzec, np. news lub events:*')} aria-label={tr('Kanał lub wzorzec')} onChange={setTarget} onKeyDown={(e) => { if (e.key === 'Enter') void subscribe(/[*?[]/.test(target) ? 'patterns' : 'channels'); }} />
        <Button testId="redis-sub-channel" size="sm" onClick={() => void subscribe('channels')}>{tr('Subskrybuj kanał')}</Button>
        <Button testId="redis-sub-pattern" size="sm" onClick={() => void subscribe('patterns')}>{tr('Subskrybuj wzorzec')}</Button>
        <Badge testId="redis-chip" tone={state?.state === 'ready' ? 'ok' : state?.state === 'closed' ? 'warning' : 'neutral'} role="status">{stateText}</Badge>
        {state?.error && <span className="redis-error-text">{state.error}</span>}
      </div>
      {(state?.channels.length || state?.patterns.length) ? (
        <div className="redis-chips" aria-label={tr('Subskrypcje')}>
          {state.channels.map((c) => <Chip key={`c${redisDataKey(c)}`} data={c} kind={tr('kanał')} onRemove={() => void unsubscribe('channels', c)} />)}
          {state.patterns.map((p) => <Chip key={`p${redisDataKey(p)}`} data={p} kind={tr('wzorzec')} onRemove={() => void unsubscribe('patterns', p)} />)}
        </div>
      ) : null}
      <div className="redis-toolbar sub">
        <form className="redis-search" onSubmit={(e) => e.preventDefault()}>
          <SearchField data-testid="redis-messages-filter" value={filter} placeholder={tr('Filtruj wiadomości')} aria-label={tr('Filtruj wiadomości')} onChange={setFilter} />
        </form>
        <Button testId="redis-pause" size="sm" icon={ps?.paused ? 'play' : 'pause'} aria-pressed={!!ps?.paused} onClick={() => setPaused(sessionId, !ps?.paused)}>
          {ps?.paused ? tr('Wznów ({count} nowych)', { count: ps.held.length }) : tr('Wstrzymaj')}
        </Button>
        <Button size="sm" onClick={() => { updatePubSub(sessionId, () => ({ messages: [], held: [] })); setSelected(null); }}>{tr('Wyczyść')}</Button>
        <span className="redis-grow" />
        {dropped > 0 && <Badge testId="redis-chip" tone="warning" title={tr('Wiadomości przychodziły szybciej, niż można je pokazać')}>{tr('Pominięto: {count}', { count: dropped })}</Badge>}
        <span className="redis-dim redis-msg-count">{tr('Wiadomości: {count}', { count: messages.length })}</span>
      </div>
      <div className="redis-pubsub-main">
        <div className="redis-msg-head" aria-hidden="true"><span>{tr('Czas')}</span><span>{tr('Kanał')}</span><span>{tr('Wiadomość')}</span></div>
        <VirtualList className="redis-msg-list" label={tr('Wiadomości')} count={shown.length} rowHeight={26}
          row={(i) => <MessageRow index={i} m={shown[i]} current={shown[i].seq === selected} onPick={() => setSelected(shown[i].seq)} />}
          end={!shown.length ? <div className="redis-empty redis-dim">{state?.state === 'ready' ? tr('Czekam na wiadomości…') : tr('Zasubskrybuj kanał, aby zobaczyć wiadomości')}</div> : null} />
        {current && <MessageDetail m={current} onClose={() => setSelected(null)} />}
      </div>
      {readOnly ? <div className="redis-foot redis-dim">{tr('Połączenie tylko do odczytu: publikowanie jest wyłączone.')}</div> : (
        <form className="redis-publish" onSubmit={(e) => { e.preventDefault(); void publish(); }}>
          <Input testId="redis-pub-channel" className="redis-pub-channel" value={channel} placeholder={tr('Kanał')} aria-label={tr('Kanał')} onChange={setChannel} />
          <Input testId="redis-pub-message" className="redis-pub-message" value={message} placeholder={tr('Wiadomość')} aria-label={tr('Wiadomość')} onChange={setMessage} />
          <Button testId="redis-publish-btn" variant="primary" type="submit" disabled={!channel}>{tr('Opublikuj')}</Button>
        </form>
      )}
    </div>
  );
}

function Chip({ data, kind, onRemove }: { data: RedisData; kind: string; onRemove: () => void }) {
  const { tr } = useI18n();
  return (
    <span data-testid="redis-sub-chip" className="redis-sub-chip" title={kind}>
      <span className="redis-dim">{kind}</span> <DataText data={data} />
      <IconButton size="sm" icon="close" label={tr('Anuluj subskrypcję {name}', { name: redisDataDisplay(data) })} onClick={onRemove} />
    </span>
  );
}

function MessageRow({ index, m, current, onPick }: { index: number; m: RedisPubSubRow; current: boolean; onPick: () => void }) {
  return (
    <div data-testid={`redis-msg-${index}`} className={`redis-msg-row ${current ? 'current' : ''}`} onClick={onPick}>
      <span className="redis-mono redis-dim">{clockTime(m.time)}</span>
      <span className="redis-msg-channel"><DataText data={m.channel} />{m.pattern !== undefined && <span className="redis-msg-pattern">{redisDataDisplay(m.pattern)}</span>}</span>
      <span className="redis-msg-payload">{isBinaryData(m.payload.data) && <span data-testid="redis-bin" className="redis-bin">bin</span>}{preview(m.payload.data, 400)}</span>
    </div>
  );
}

function MessageDetail({ m, onClose }: { m: RedisPubSubRow; onClose: () => void }) {
  const { tr } = useI18n();
  const binary = isBinaryData(m.payload.data);
  const text = redisDataDisplay(m.payload.data);
  const json = !binary && isJsonText(text);
  const [pretty, setPretty] = useState(true);
  const body = binary ? hexDump(m.payload.data).join('\n') : json && pretty ? formatJson(text) ?? text : text;
  return (
    <div className="redis-editor">
      <div className="redis-editor-head">
        <span className="redis-mono redis-dim">{clockTime(m.time)}</span> <DataText data={m.channel} className="redis-strong" />
        {m.pattern !== undefined && <span className="redis-dim">{tr('wzorzec {pattern}', { pattern: redisDataDisplay(m.pattern) })}</span>}
        <span className="redis-dim">{formatBytes(m.payload.bytes)}{m.payload.truncated ? ` ${tr('(ucięto)')}` : ''}</span>
        <span className="redis-grow" />
        {json && <Checkbox checked={pretty} onChange={setPretty} label="JSON" />}
        <Button variant="ghost" size="sm" onClick={() => { window.mc.clipboardWrite(text); toast(tr('Skopiowano')); }}>{tr('Kopiuj')}</Button>
        <IconButton size="sm" icon="close" label={tr('Zamknij')} onClick={onClose} />
      </div>
      <pre data-testid="redis-message-body" className="redis-msg-body">{body}</pre>
    </div>
  );
}
