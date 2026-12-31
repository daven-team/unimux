import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChangelogResult } from '../../../../shared/changelog';
import { newsRows, newsTitle, parseNews, type NewsRow } from '../../../../shared/news';
import { useI18n } from '../../i18n';
import { closeModal } from '../../store';
import { Badge, Button, Dialog, Item, PanelList, Select, Skeleton, useHoldBusy } from '../../ui';
import { useUpdateLook } from '../UpdateBadge';
import { answerOf, useUpdateOffer } from '../updateOffer';
import { markNewsSeen, seenVersion } from './newsSeen';
import { NewsNotes } from './NewsNotes';
import { loadOwnNotes, type OwnNotes } from './ownNotes';
import '../../ui/ScrollEdges.css';
import './news.css';

const RELEASES_PAGE = 'https://github.com/daven-team/unimux/releases';
/** The page waits no longer than this to know which version runs. */
const VERSION_WAIT_MS = 600;
const NOTHING: ChangelogResult = { entries: [], stale: false };

/**
 * The versions GitHub knows: the saved copy at once, and behind it the list read again at each opening; the app asks at most
 * once in ten minutes.
 */
function useReleases() {
  const [result, setResult] = useState<ChangelogResult | null>(null);
  const [isLoading, setLoading] = useState(true);
  const [isAgain, setAgain] = useState(false);
  // The saved copy was looked at, whether there is one or not.
  const [isKnown, setKnown] = useState(false);
  const load = useCallback((isForced: boolean) => {
    setLoading(true);
    setAgain(isForced);
    window.mc.getChangelog(isForced)
      .catch((error): ChangelogResult => ({ ...NOTHING, error: String(error) }))
      .then((next) => { setResult((old) => (next.entries.length || !old ? next : { ...next, entries: old.entries })); setKnown(true); setLoading(false); });
  }, []);
  useEffect(() => {
    window.mc.savedChangelog().catch(() => NOTHING).then((saved) => {
      if (saved.entries.length) setResult((newer) => newer ?? saved);
      setKnown(true);
    });
    load(false);
  }, [load]);
  return { result, isKnown, isLoading, isAgain: isLoading && isAgain, retry: () => load(true) };
}

function useOwnNotes(): OwnNotes | null {
  const { language } = useI18n();
  const [own, setOwn] = useState<OwnNotes | null>(null);
  useEffect(() => {
    let isOn = true;
    loadOwnNotes(language).catch((): OwnNotes => ({ version: '', notes: '', language: 'en' })).then((next) => { if (isOn) setOwn(next); });
    return () => { isOn = false; };
  }, [language]);
  return own;
}

/** "Co nowego": the versions at the left, the newest first, and what the chosen one brought beside them. */
export function NewsDialog() {
  const i18n = useI18n();
  const { tr, language } = i18n;
  const { offer, update, currentVersion } = useUpdateOffer();
  const look = useUpdateLook();
  const { result, isKnown, isLoading, isAgain, retry } = useReleases();
  const isRetrying = useHoldBusy(isAgain, 700);
  const own = useOwnNotes();
  // The marks of this opening stay until it closes.
  const [seen] = useState(seenVersion);
  useEffect(() => { if (currentVersion) markNewsSeen(currentVersion); }, [currentVersion]);

  const offered = offer ? update.version : undefined;
  const rows = useMemo(() => newsRows(result?.entries ?? [], { current: currentVersion, seen, offered }), [result, currentVersion, seen, offered]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), VERSION_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  // A newer version that only the list from GitHub has comes on top later: the page in front of the reader stays.
  const first = (isKnown && currentVersion) || isLate ? rows.find((r) => r.state === 'new') ?? rows.find((r) => r.state === 'installed') ?? rows[0] : undefined;
  useEffect(() => { if (first && chosen === null) setChosen(first.version); }, [first, chosen]);
  const row = rows.find((r) => r.version === chosen);

  const list = useRef<HTMLDivElement>(null);
  const select = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const isReady = row !== undefined;
  // On opening the keys are on the chosen version, unless the user went somewhere else meanwhile.
  // A moment later: the list makes its new rows reachable only then.
  useEffect(() => queueMicrotask(() => {
    const dialog = page.current?.closest('[aria-modal]');
    if (!isReady || !dialog || (document.activeElement !== dialog && document.activeElement !== document.body)) return;
    const option = list.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
    option?.focus({ preventScroll: true });
    if (!option || document.activeElement !== option) select.current?.querySelector('button')?.focus();
  }), [isReady]);
  useLayoutEffect(() => { page.current?.scrollTo?.({ top: 0 }); }, [row?.version]);

  const entry = result?.entries.find((e) => e.version === row?.version);
  const isOwn = !!own?.notes && own.version === row?.version;
  // Those of the running version wait for the ones it brings along, or the English text would stand there first.
  const isWaiting = row?.state === 'installed' ? !own : !result;
  const markdown = isOwn ? own.notes : isWaiting ? '' : entry?.notes ?? '';
  const news = useMemo(() => parseNews(markdown), [markdown]);
  const lang = isOwn ? own.language : 'en';
  const title = news.title || newsTitle(entry?.name ?? '');

  const date = (iso: string, dateStyle: 'long' | 'medium') => {
    const day = new Date(iso);
    return iso && !Number.isNaN(day.getTime()) ? new Intl.DateTimeFormat(language, { dateStyle }).format(day) : '';
  };
  const stateOf = ({ state }: NewsRow) => (state === 'installed' ? tr('Zainstalowana') : state === 'new' ? tr('Nowa') : '');
  const facts = row && [title && `unimux ${row.version}`, date(row.date, 'long'), markdown && lang !== language && tr('po angielsku')].filter(Boolean).join(' · ');
  const isOffline = !isLoading && !!(result?.error || result?.stale);
  const answer = look.isAnswered ? answerOf(update, currentVersion, !!offer, i18n) : null;

  const versions = <>
    <PanelList ref={list} role="listbox" ariaLabel={tr('Wersje')} testId="news-versions" className="news-versions">
      {rows.map((r) => (
        <Item key={r.version} selected={r === row} testId={`news-${r.version}`} onFocus={() => setChosen(r.version)} onClick={() => setChosen(r.version)}
          title={<span className="news-version">{r.version}{r.isUnread && <span className="news-dot" role="img" aria-label={tr('Nieprzeczytane')} title={tr('Nieprzeczytane')} />}</span>}
          description={date(r.date, 'medium') || (r.state === 'installed' ? tr('Ta wersja') : undefined)}
          meta={r.state && <Badge tone={r.state === 'new' ? 'accent' : 'ok'}>{stateOf(r)}</Badge>} />
      ))}
    </PanelList>
    {!result && <Skeleton lines={5} className="news-waits" />}
    <div className="news-side-foot">
      {isOffline || isRetrying
        ? <><span role="status">{tr('Brak połączenia z GitHubem')}</span><Button size="sm" loading={isRetrying} keepsFocus testId="news-retry" onClick={retry}>{tr('Ponów')}</Button></>
        : <Button variant="ghost" size="sm" iconRight="external" testId="news-all" onClick={() => window.mc.openExternal(RELEASES_PAGE)}>{tr('Wszystkie wersje')}</Button>}
    </div>
  </>;

  return (
    <Dialog open onClose={closeModal} title={tr('Co nowego')} size="xl" side={versions} initialFocus="dialog" testId="dialog-changelog">
      <div ref={select} className="news-choose">
        <Select value={row?.version ?? ''} aria-label={tr('Wersje')} testId="news-choose" onChange={(e) => setChosen(e.target.value)}>
          {rows.map((r) => <option key={r.version} value={r.version}>{[r.version, date(r.date, 'medium'), stateOf(r)].filter(Boolean).join(' · ')}</option>)}
        </Select>
      </div>
      {row && (
        <header className="news-head">
          <div className="news-head__text">
            <h3>{title || `unimux ${row.version}`}</h3>
            <p>{facts}</p>
          </div>
          {row === rows[0] && row.state === 'new' && (offer
            ? <Button variant={offer.tone === 'accent' ? 'primary' : 'secondary'} icon={offer.icon} loading={offer.isBusy} keepsFocus disabled={!offer.onClick} testId="news-update"
              aria-label={offer.action ? `${offer.text}. ${offer.action}` : undefined} title={[offer.text, offer.detail, offer.action].filter(Boolean).join('\n')} onClick={offer.onClick}>{offer.text}</Button>
            : <Button icon="refresh" loading={look.isBusy} keepsFocus testId="news-update" onClick={() => void look.look()}>{tr('Sprawdź aktualizacje')}</Button>)}
          {answer && !offer && <p role="status" title={answer.reason} data-testid="news-answer">{answer.text}</p>}
        </header>
      )}
      <div ref={page} className="news-page ui-scroll-edges ui-scroll-edges--top" tabIndex={0} role="region" aria-label={row ? `unimux ${row.version}` : tr('Co nowego')} data-testid="news-page">
        <div className="news-column">
          {markdown ? <NewsNotes key={row?.version} news={news} lang={lang} />
            : !row || isWaiting ? <Skeleton lines={6} />
              : <p className="news-none">{tr('Brak opisu zmian.')}</p>}
        </div>
      </div>
    </Dialog>
  );
}
