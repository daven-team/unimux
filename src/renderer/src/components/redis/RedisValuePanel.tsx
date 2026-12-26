// The value of one key (1.0.0), whose name is in the head of the right panel: the view of its type (RedisValues.tsx), when it
// expires (set / persist), and in "..." rename (overwrite only after a confirmation), copy and delete (confirmed). Read-only
// connections show no edit controls.
import { useEffect, useState, type ReactNode } from 'react';
import { isBinaryData, redisDataDisplay, type RedisData, type RedisKeyInfo } from '../../../../shared/dbRedis';
import { formatBytes, formatTtl, parseTtlInput } from '../../../../shared/redisView';
import { useI18n } from '../../i18n';
import { askChoice, toast } from '../../store';
import { resultText, whereText, withTab } from '../../redis/redisClient';
import { Button, Field, Icon, Input } from '../../ui';
import type { MenuItem } from '../../ui/types';
import { RedisDialog, useOffline } from './common';
import { ValueFrame } from './ValueFrame';
import { HashView, ListView, SetView, StreamView, StringView, ZsetView } from './RedisValues';

/** From this many fields or members on they have a search and their number is said. */
export const LONG = 20;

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
  /** How many fields, members or bytes it has, as the key browser read it. */
  length: number;
  /** The type of the key, said after its name. */
  remark: string;
  /** What can be done with the key itself. */
  keyMenu: readonly MenuItem[];
  /** When it expires; a button where that can be changed. */
  expiry: ReactNode;
}

export function RedisValuePanel({ tabId, info, readOnly, onChanged, onGone }: {
  tabId: string; info: RedisKeyInfo; readOnly: boolean; onChanged: (key: RedisData) => void; onGone: (key: RedisData, renamedTo?: RedisData) => void;
}) {
  const { tr, language } = useI18n();
  const offline = useOffline();
  const where = whereText(tabId);
  const [dialog, setDialog] = useState<null | 'ttl' | 'rename'>(null);
  const [generation, setGeneration] = useState(0);
  const key = info.key;
  const ttl = formatTtl(info.ttlMs);
  const remove = async () => {
    const choice = await askChoice(tr('Usunąć klucz?'), `${redisDataDisplay(key)}\n${where}`, [{ label: tr('Usuń'), value: 'delete', danger: true }]);
    if (choice !== 'delete') return;
    const r = await withTab(tabId, (sid) => window.mc.db.redis.write(sid, { op: 'delete', keys: [key] }));
    if (!r.ok) { toast(resultText(r), 'error'); return; }
    toast(tr('Klucz usunięty'));
    onGone(key);
  };
  const reload = () => { onChanged(key); setGeneration((g) => g + 1); };
  const expiry = ttl ? tr('Wygasa za {ttl}', { ttl }) : tr('Bez wygaśnięcia');
  const size = info.length === undefined ? '' : info.type !== 'string' ? (info.length >= LONG ? info.length.toLocaleString(language) : '') : info.length >= 1024 ? formatBytes(info.length) : '';
  const props: ValueProps = {
    tabId, keyName: key, readOnly, where, length: info.length ?? 0, onChanged: () => onChanged(key), onReload: reload,
    remark: [info.type ?? '?', isBinaryData(key) && 'bin', size].filter(Boolean).join(' · '),
    keyMenu: [
      { id: 'copy-name', label: tr('Kopiuj nazwę klucza'), onSelect: () => window.mc.clipboardWrite(redisDataDisplay(key)) },
      ...(readOnly ? [] : [{ id: 'redis-rename', label: tr('Zmień nazwę'), disabled: offline, onSelect: () => setDialog('rename') }]),
      { id: 'refresh', label: tr('Odśwież'), onSelect: reload },
      ...(readOnly ? [] : [{ separator: true as const }, { id: 'redis-delete-key', label: tr('Usuń klucz'), danger: true, disabled: offline, onSelect: () => void remove() }]),
    ],
    expiry: readOnly
      ? <span data-testid="redis-ttl-btn" className="redis-expiry"><Icon name="clock" size={14} />{expiry}</span>
      : <Button testId="redis-ttl-btn" variant="ghost" size="sm" icon="clock" disabled={offline} onClick={() => setDialog('ttl')}>{expiry}</Button>,
  };
  return (
    <div className="redis-value" key={generation}>
      {info.type === 'string' ? <StringView {...props} hasExpiry={!!ttl} />
        : info.type === 'hash' ? <HashView {...props} />
          : info.type === 'list' ? <ListView {...props} />
            : info.type === 'set' ? <SetView {...props} />
              : info.type === 'zset' ? <ZsetView {...props} />
                : info.type === 'stream' ? <StreamView {...props} />
                  : <ValueFrame p={props}><p className="redis-value-wait">{tr('Ten typ ({type}) nie ma podglądu. Użyj konsoli.', { type: info.type ?? '?' })}</p></ValueFrame>}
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
