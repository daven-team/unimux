// The browser beside a chat, in its tab of the right panel (shared/rightPanel.ts): the tabs, the address, the page and the bar that says
// who has it. Behind the switch `agentBrowser`: without it no chat has this tab, so none of this is loaded. In the big view
// (`frameNow().foot`) it lies over the messages, and the message field of the chat stays free under it.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { browserAllowed, type BrowserTab, type BrowserView } from '../../../shared/browser';
import { outsideAddress, siteOf } from '../../../shared/browserAddress';
import type { MessageKey } from '../../../shared/i18n';
import { useThread } from '../agent/threadIndex';
import { visibleText } from '../dashboard/scriptText';
import { useI18n } from '../i18n';
import { closeRight, growBrowser, shrinkBrowser, useFrame, useRightPanel } from '../shell/rightPanelStore';
import { openSettings } from '../settings/openSettings';
import { toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { openMenuAt } from '../ui/ContextMenu';
import { EmptyState } from '../ui/EmptyState';
import { IconButton } from '../ui/IconButton';
import { MoreButton } from '../ui/MoreButton';
import type { MenuItem } from '../ui/types';
import { WindowTabs } from '../ui/WindowTabs';
import { AddressField } from './AddressField';
import { BrowserBar } from './BrowserBar';
import { flashBrowser, noteBrowser, useBrowserView } from './browserStore';
import { BrowserSteps } from './BrowserSteps';
import { clearBrowserData } from './clearData';
import { PagePlace } from './PagePlace';
import './browser.css';

/** As many as a chat may have (unimux-browser limits.rs). */
const MAX_TABS = 8;
const NEW_TAB = 'new';
const FAILURES: Readonly<Record<NonNullable<BrowserTab['hasFailed']>, MessageKey>> = {
  crashed: 'Strona przestała działać', offline: 'Nie ma połączenia z tą stroną', blocked: 'Tej strony nie można tu otworzyć',
  tookTooMuch: 'Strona zajęła za dużo pamięci i została zamknięta',
};
const NOTHING: Omit<BrowserView, 'threadId'> = { tabs: [], current: 0, holder: 'nobody', canGoBack: false, canGoForward: false, isStopped: false };

export default function BrowserPanel() {
  const { tr } = useI18n();
  const threadId = useRightPanel((st) => st.chatId);
  if (threadId === null) return <EmptyState icon="globe" title={tr('Przeglądarka należy do czatu')} description={tr('Napisz pierwszą wiadomość, a potem otwórz tu stronę.')} />;
  return <ChatBrowser key={threadId} threadId={threadId} />;
}

function ChatBrowser({ threadId }: { threadId: string }) {
  const { tr } = useI18n();
  const view = useBrowserView(threadId) ?? { ...NOTHING, threadId };
  const isAllowed = useStore((st) => browserAllowed(st.s.settings));
  const isBig = useFrame((frame) => frame.foot);
  const head = useRightPanel((st) => st.head);
  const thread = useThread(threadId);
  /** A tab the user asked for that has no page yet: nobody else knows of it. */
  const [isNew, setNew] = useState(false);
  const [hasSteps, setSteps] = useState(false);
  const address = useRef<HTMLInputElement>(null);
  const api = window.mc.browser;
  useEffect(() => { void api.view(threadId).then((found) => { if (found) noteBrowser(found); }, () => undefined); }, [api, threadId]);

  const tab = isNew ? undefined : view.tabs.find((one) => one.id === view.current);
  // The agent opened or chose a page while the user had an empty tab: what it does has to be seen.
  const isLocked = view.holder === 'agent' || view.holder === 'asked';
  useEffect(() => { if (isLocked) setNew(false); }, [isLocked, view.current]);

  // The button that was pressed is gone: its counterpart has the focus, not the X.
  const size = useRef<HTMLButtonElement>(null);
  const wasBig = useRef(isBig);
  useLayoutEffect(() => {
    if (wasBig.current === isBig) return;
    wasBig.current = isBig;
    if (!document.activeElement || document.activeElement === document.body) size.current?.focus({ preventScroll: true });
  }, [isBig]);

  const quiet = (work: Promise<unknown>): void => void work.catch(() => undefined);
  const go = (to: 'back' | 'forward' | 'reload' | 'stop') => quiet(api.go(threadId, to));
  const open = async (url: string): Promise<void> => {
    noteBrowser(await api.open(threadId, url, isNew));
    setNew(false);
  };
  const nameOf = (one: BrowserTab): string => visibleText(one.title).trim() || siteOf(one.url) || tr('Nowa karta');
  const addTab = () => {
    if (view.tabs.length >= MAX_TABS) return toast(tr('Czat może mieć najwyżej {count} otwartych stron.', { count: MAX_TABS }));
    setNew(true);
    // An empty field that is there already takes the focus itself no more.
    address.current?.focus();
  };
  const showTab = (id: string) => {
    if (id === NEW_TAB) return;
    setNew(false);
    if (Number(id) !== view.current) quiet(api.tab(threadId, Number(id), 'show'));
  };
  const closeTab = (id: string) => { if (id === NEW_TAB) setNew(false); else quiet(api.tab(threadId, Number(id), 'close')); };
  const chosen = isNew ? NEW_TAB : String(view.current);
  const tabs = [...view.tabs.map((one) => ({ id: String(one.id), label: nameOf(one) })), ...(isNew ? [{ id: NEW_TAB, label: tr('Nowa karta') }] : [])];

  const outside = outsideAddress(tab?.url);
  const more: MenuItem[] = [
    { id: 'outside', label: tr('Otwórz w mojej przeglądarce'), icon: 'external', disabled: outside === null, onSelect: () => { if (outside) window.mc.openExternal(outside); } },
    { id: 'steps', label: tr('Co robił agent'), icon: 'history', testId: 'browser-menu-steps', onSelect: () => setSteps(true) },
    { separator: true },
    { id: 'clear', label: tr('Wyczyść dane przeglądarki'), icon: 'trash', onSelect: () => void clearBrowserData() },
    { id: 'close', label: tr('Zamknij przeglądarkę'), icon: 'close', disabled: view.tabs.length === 0, onSelect: () => { quiet(api.close(threadId)); closeRight(); } },
  ];
  const tabMenu = (el: HTMLElement) => openMenuAt(el, [
    { header: tr('Otwarte strony') },
    ...tabs.map((one): MenuItem => ({ id: one.id, label: one.label, checked: one.id === chosen, onSelect: () => showTab(one.id) })),
    { separator: true },
    { id: 'add', label: tr('Nowa karta'), icon: 'plus', disabled: isLocked, onSelect: addTab },
    { id: 'close', label: tr('Zamknij kartę'), icon: 'close', disabled: isLocked, onSelect: () => closeTab(chosen) },
  ], { label: tr('Otwarte strony') });

  const onKeyDown = (e: KeyboardEvent) => {
    const isPlain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'l') address.current?.focus();
    else if (isLocked || !tab) return;
    else if (e.key === 'F5' && isPlain) go('reload');
    else if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowLeft') go('back');
    else if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowRight') go('forward');
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const isEmpty = view.tabs.length === 0;
  const hint = isAllowed ? tr('Możesz też poprosić agenta, żeby coś tu otworzył.')
    : <>{tr('Agenci nie używają tej przeglądarki.')} <Button variant="link" size="sm" testId="browser-allow" onClick={() => openSettings('behaviour', { row: 'agent-browser' })}>{tr('Włącz w ustawieniach')}</Button></>;
  const add = <IconButton icon="plus" size="sm" label={tr('Nowa karta')} disabled={isLocked || isNew} testId="browser-add" onClick={addTab} />;
  const hasNews = (thread?.unread ?? 0) > 0;
  const field = (size: 'sm' | 'lg') => (
    <AddressField key={isNew ? NEW_TAB : `${size}`} ref={address} size={size} url={tab?.url ?? ''} isSecure={tab?.isSecure ?? true} disabled={isLocked} autoFocus={isNew}
      onOpen={open} onLeave={isNew ? () => setNew(false) : undefined} />
  );
  return (
    <div className="browser" data-testid="browser" data-size={isBig ? 'big' : 'small'} onKeyDown={onKeyDown}>
      {head && createPortal(<>
        {isBig && !isEmpty && <WindowTabs className="browser-tabs" value={chosen} tabs={tabs} ariaLabel={tr('Otwarte strony')} testId="browser-tabs" onChange={showTab} onClose={isLocked ? undefined : closeTab} />}
        {isBig && !isEmpty && add}
        <span className="right-panel__space" />
        {isBig
          ? <Button ref={size} size="sm" icon="chat" variant={hasNews ? 'primary' : 'secondary'} title={hasNews ? tr('Nowa wiadomość w czacie') : undefined} aria-label={hasNews ? `${tr('Wróć do czatu')}, ${tr('Nowa wiadomość w czacie')}` : undefined} testId="browser-to-chat" onClick={shrinkBrowser}>{tr('Wróć do czatu')}</Button>
          : <IconButton ref={size} icon="width" size="sm" label={tr('Większy')} testId="browser-grow" onClick={growBrowser} />}
        <MoreButton items={more} size="sm" testId="right-panel-more" />
      </>, head)}
      {!isEmpty && (
        <div className="browser-row">
          <IconButton icon="arrow-left" size="sm" label={tr('Wstecz')} disabled={isLocked || !tab || !view.canGoBack} testId="browser-back" onClick={() => go('back')} />
          <IconButton className="browser-row__forward" icon="arrow-right" size="sm" label={tr('Do przodu')} disabled={isLocked || !tab || !view.canGoForward} testId="browser-forward" onClick={() => go('forward')} />
          {tab?.isLoading
            ? <IconButton icon="close" size="sm" label={tr('Przestań wczytywać')} disabled={isLocked} testId="browser-reload" onClick={() => go('stop')} />
            : <IconButton icon="refresh" size="sm" label={tr('Odśwież')} disabled={isLocked || !tab} testId="browser-reload" onClick={() => go('reload')} />}
          {field('sm')}
          {!isBig && (tabs.length > 1
            ? <Button size="sm" variant="ghost" iconRight="chevron-down" aria-haspopup="menu" aria-label={tr('Otwarte strony: {count}', { count: tabs.length })} testId="browser-tab-list" onClick={(e) => tabMenu(e.currentTarget)}>{String(tabs.length)}</Button>
            : add)}
        </div>
      )}
      {isEmpty ? (
        <EmptyState className="browser-empty" icon="globe" title={tr('Przeglądarka')} testId="browser-empty"
          description={<>{field('lg')}<span className="browser-empty__more">{hint}</span></>} />
      ) : !tab ? (
        <EmptyState className="browser-empty" icon="globe" description={hint} />
      ) : tab.hasFailed ? (
        <EmptyState className="browser-empty" icon="globe" title={tr(FAILURES[tab.hasFailed] ?? FAILURES.crashed)} description={siteOf(tab.url)} testId="browser-failed"
          actions={tab.hasFailed !== 'blocked' && !isLocked && <Button onClick={() => go('reload')}>{tr('Spróbuj ponownie')}</Button>} />
      ) : (
        <PagePlace threadId={threadId} label={tr('Strona: {title}', { title: nameOf(tab) })} isLocked={isLocked} onLockedClick={() => flashBrowser(threadId)} />
      )}
      <BrowserBar view={view} />
      {hasSteps && <BrowserSteps threadId={threadId} onClose={() => setSteps(false)} />}
    </div>
  );
}
