// The value of one key (1.0.0): its type, TTL (set / persist), length and size, rename (overwrite only after a confirmation),
// copy, delete (confirmed), and the view of its type (RedisValues.tsx). Read-only connections show no edit controls.
import { useEffect, useState } from 'react';
import { redisDataDisplay, type RedisData, type RedisKeyInfo } from '../../../../shared/dbRedis';
import { formatBytes, formatTtl, parseTtlInput } from '../../../../shared/redisView';
import { useI18n } from '../../i18n';
import { askChoice, toast } from '../../store';
import { resultText, whereText, withTab } from '../../redis/redisClient';
import { openMenuAt } from '../../ui/ContextMenu';
import { PANE_CLOSE } from '../../ui/coveringPane';
import { Button, Field, IconButton, Input } from '../../ui';
import { DataText, RedisDialog, TypeBadge, useOffline } from './common';
import { HashView, ListView, SetView, StreamView, StringView, ZsetView } from './RedisValues';

export interface ValueProps {
  tabId: string;
  keyName: RedisData;
  readOnly: boolean;
  /** Something changed the key (TTL, length): the browser reads its details again. */
  onChanged: () => void;
  /** The key holds another type now or vanished: the panel reads it again. */
  onReload: () => void;
  /** Where the value lives, for confirmations: "local redis · DB 3". */
  where: string;
}

export function RedisValuePanel({ tabId, info, readOnly, onChanged, onGone, onClose }: {
  tabId: string; info: RedisKeyInfo; readOnly: boolean; onChanged: (key: RedisData) => void; onGone: (key: RedisData, renamedTo?: RedisData) => void; onClose: () => void;
}) {
  const { tr } = useI18n();
  const offline = useOffline();
  const where = whereText(tabId);
  const [dialog, setDialog] = useState<null | 'ttl' | 'rename'>(null);
  const [generation, setGeneration] = useState(0);
  const key = info.key;
  const ttl = formatTtl(info.ttlMs);
  const remove = async () => {
    const choice = await askChoice(tr('Usunąć klucz?'), `${redisDataDisplay(key)}
${where}`, [{ label: tr('Usuń'), value: 'delete', danger: true }]);
    if (choice !== 'delete') return;
    const r = await withTab(tabId, (sid) => window.mc.db.redis.write(sid, { op: 'delete', keys: [key] }));
    if (!r.ok) { toast(resultText(r), 'error'); return; }
    toast(tr('Klucz usunięty'));
    onGone(key);
  };
  const props: ValueProps = { tabId, keyName: key, readOnly, onChanged: () => onChanged(key), onReload: () => { onChanged(key); setGeneration((g) => g + 1); }, where };
  const copyName = () => { window.mc.clipboardWrite(redisDataDisplay(key)); toast(tr('Skopiowano')); };
  // Below about 420 px the actions move into one menu (the container query in redis.css shows either the buttons or the menu).
  const moreMenu = (el: HTMLElement) => openMenuAt(el, [
    { id: 'copy-name', label: tr('Kopiuj nazwę'), onSelect: copyName },
    ...(readOnly ? [] : [{ id: 'rename', label: tr('Zmień nazwę'), disabled: offline, onSelect: () => setDialog('rename') }]),
    { id: 'refresh', label: tr('Odśwież'), onSelect: () => props.onReload() },
    ...(readOnly ? [] : [{ separator: true as const }, { id: 'remove', label: tr('Usuń'), danger: true, disabled: offline, onSelect: () => void remove() }]),
  ]);
  return (
    <div className="redis-value">
      <header data-testid="redis-value-head" className="redis-value-head">
        <TypeBadge type={info.type} />
        <DataText data={key} testId="redis-value-key" className="redis-value-key" title={redisDataDisplay(key)} />
        <span className="redis-grow" />
        <span className="redis-value-actions">
          <Button variant="ghost" size="sm" title={tr('Kopiuj nazwę klucza')} onClick={copyName}>{tr('Kopiuj nazwę')}</Button>
          {!readOnly && <Button testId="redis-rename" variant="ghost" size="sm" icon="edit" disabled={offline} onClick={() => setDialog('rename')}>{tr('Zmień nazwę')}</Button>}
          <Button variant="ghost" size="sm" onClick={() => props.onReload()}>{tr('Odśwież')}</Button>
          {!readOnly && <Button testId="redis-delete-key" variant="danger" size="sm" disabled={offline} onClick={() => void remove()}>{tr('Usuń')}</Button>}
        </span>
        <IconButton className="redis-value-more" size="sm" icon="more-horizontal" label={tr('Więcej akcji')} onClick={(e) => moreMenu(e.currentTarget)} />
        {/* Only where the value lies over the keys (redis.css). */}
        <IconButton {...PANE_CLOSE} className="redis-value-close" size="sm" icon="close" label={tr('Zamknij szczegóły')} testId="redis-value-close" onClick={onClose} />
      </header>
      <div className="redis-value-meta">
        <span className="redis-meta-item">TTL: {readOnly
          ? <span data-testid="redis-ttl-btn" className="redis-strong">{ttl ?? tr('bez wygaśnięcia')}</span>
          : <Button testId="redis-ttl-btn" size="sm" icon="clock" disabled={offline} onClick={() => setDialog('ttl')}>{ttl ?? tr('bez wygaśnięcia')}</Button>}</span>
        {info.length !== undefined && <span className="redis-meta-item">{info.type === 'string' ? tr('Rozmiar: {size}', { size: formatBytes(info.length) }) : tr('Elementów: {count}', { count: info.length.toLocaleString() })}</span>}
        {info.memory !== undefined && <span className="redis-meta-item">{tr('Pamięć: {size}', { size: formatBytes(info.memory) })}</span>}
      </div>
      <div className="redis-value-body" key={generation}>
        {info.type === 'string' ? <StringView {...props} />
          : info.type === 'hash' ? <HashView {...props} />
            : info.type === 'list' ? <ListView {...props} />
              : info.type === 'set' ? <SetView {...props} />
                : info.type === 'zset' ? <ZsetView {...props} />
                  : info.type === 'stream' ? <StreamView {...props} />
                    : <div className="redis-center">{tr('Ten typ ({type}) nie ma podglądu. Użyj konsoli.', { type: info.type ?? '?' })}</div>}
      </div>
      {dialog === 'ttl' && <TtlDialog tabId={tabId} keyName={key} ttlMs={info.ttlMs ?? null} onClose={() => setDialog(null)} onDone={() => { setDialog(null); onChanged(key); }} />}
      {dialog === 'rename' && <RenameDialog tabId={tabId} keyName={key} onClose={() => setDialog(null)} onDone={(to) => { setDialog(null); onGone(key, to); }} />}
    </div>
  );
}

function TtlDialog({ tabId, keyName, ttlMs, onClose, onDone }: { tabId: string; keyName: RedisData; ttlMs: number | null; onClose: () => void; onDone: () => void }) {
  const { tr } = useI18n();
  const [text, setText] = useState(ttlMs ? String(Math.round(ttlMs / 1000)) : '');
  const [error, setError] = useState<string | null>(null);
  const apply = async (persist: boolean) => {
    const ms = persist ? null : parseTtlInput(text);
    if (!persist && ms === null) { setError(tr('Nieprawidłowy czas wygaśnięcia')); return; }
    const r = await withTab(tabId, (sid) => window.mc.db.redis.write(sid, persist ? { op: 'persist', key: keyName } : { op: 'expire', key: keyName, ttlMs: ms! }));
    if (!r.ok) { setError(resultText(r)); return; }
    onDone();
  };
  return (
    <RedisDialog title={tr('Czas wygaśnięcia')} onClose={onClose} actions={<>
      {ttlMs !== null && <Button testId="redis-persist" size="sm" onClick={() => void apply(true)}>{tr('Usuń wygaśnięcie')}</Button>}
      <span className="redis-grow" />
      <Button size="sm" onClick={onClose}>{tr('Anuluj')}</Button>
      <Button testId="redis-ttl-save" variant="primary" size="sm" onClick={() => void apply(false)}>{tr('Ustaw')}</Button>
    </>}>
      <p className="redis-dim">{ttlMs === null ? tr('Klucz nie wygasa.') : tr('Wygasa za {ttl}', { ttl: formatTtl(ttlMs) ?? '' })}</p>
      <Field label={tr('Nowy czas (sekundy lub z jednostką)')}>
        <Input testId="redis-ttl-input" autoFocus value={text} placeholder={tr('np. 60, 5m, 2h, 1d')} onChange={setText} onKeyDown={(e) => { if (e.key === 'Enter') void apply(false); }} />
      </Field>
      {error && <p className="redis-error-text" role="alert">{error}</p>}
    </RedisDialog>
  );
}

function RenameDialog({ tabId, keyName, onClose, onDone }: { tabId: string; keyName: RedisData; onClose: () => void; onDone: (to: RedisData) => void }) {
  const { tr } = useI18n();
  const [name, setName] = useState(typeof keyName === 'string' ? keyName : '');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [name]);
  const apply = async () => {
    if (!name || name === keyName) { onClose(); return; }
    let r = await withTab(tabId, (sid) => window.mc.db.redis.write(sid, { op: 'rename', key: keyName, newKey: name }));
    if (!r.ok && r.error === 'keyExists') {
      const choice = await askChoice(tr('Klucz „{name}” już istnieje', { name }), `${tr('Nadpisanie usunie jego obecną wartość.')}\n${whereText(tabId)}`, [
        { label: tr('Nadpisz'), value: 'overwrite', danger: true },
      ]);
      if (choice !== 'overwrite') return;
      r = await withTab(tabId, (sid) => window.mc.db.redis.write(sid, { op: 'rename', key: keyName, newKey: name, overwrite: true }));
    }
    if (!r.ok) { setError(resultText(r)); return; }
    onDone(name);
  };
  return (
    <RedisDialog title={tr('Zmień nazwę klucza')} onClose={onClose} actions={<>
      <Button size="sm" onClick={onClose}>{tr('Anuluj')}</Button>
      <Button testId="redis-rename-save" variant="primary" size="sm" onClick={() => void apply()}>{tr('Zmień nazwę')}</Button>
    </>}>
      <Field label={tr('Nowa nazwa')}>
        <Input testId="redis-rename-input" autoFocus value={name} onChange={setName} onKeyDown={(e) => { if (e.key === 'Enter') void apply(); }} />
      </Field>
      {error && <p className="redis-error-text" role="alert">{error}</p>}
    </RedisDialog>
  );
}
