// One card of the Dashboard: its head (the handle to drag it by), the grip that resizes it, a menu with what the user may do, the body and who added it.
import { memo, useRef, useState } from 'react';
import { cardSpan, type Card as DashboardCard } from '../../../shared/dashboard';
import { formatAgo } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { usePaused } from '../pause';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { useConfirm } from '../ui/ConfirmDialog';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import type { MenuItem } from '../ui/types';
import { AskAgentPopover } from './AskAgentPopover';
import { CardBodyView } from './cardBodies';
import { refreshNow, userChange } from './dashboardStore';
import { ProjectName } from './ProjectName';
import { failReason } from './scriptText';

export interface CardViewProps {
  card: DashboardCard;
  /** The name of the cell, conversation or agent that added the card. */
  ownerLabel: string;
  /** Whose mark stands before the name; none when the provider is not known. */
  ownerProvider?: ProviderId | null;
  /** The project of the card, when the dashboard has more than one. */
  projectName?: string;
  /** Shown without the menu, the grip and dragging. */
  readOnly: boolean;
  /** The size shown while the user changes it; otherwise the one of the card. */
  cols?: number;
  rows?: number;
  /** The last card of the dashboard (it cannot move later). */
  last?: boolean;
  /** The time the ages are counted from. */
  now?: number;
}

/** So many intervals without a refresh, and the numbers of a card may be wrong. */
const STALE_INTERVALS = 3;

/**
 * Who added the card, and when it changed or how its refresh goes. A problem takes the whole line, with the reason alone: small cards have no room. While all is
 * well nobody asks: it shows for a card under the pointer or with the focus. A pause and an old number always show.
 */
function CardFoot({ card, ownerLabel, ownerProvider, projectName, readOnly, now }: Omit<CardViewProps, 'last' | 'cols' | 'rows'>) {
  const { tr, language } = useI18n();
  const allPaused = usePaused();
  const { refresh, lastRefresh } = card;
  const refreshPaused = card.refreshPaused || allPaused;
  const last = refresh ? lastRefresh : undefined;
  // In a pause of everything the user may still refresh the card by hand.
  if (last && !last.ok && !card.refreshPaused) {
    if (last.kind === 'consent') {
      return (
        <div className="dash-card-foot">
          <span className="dash-refresh is-consent"><Icon name="shield" size={12} /><span className="dash-refresh-text">{tr('Wymaga zgody')}</span></span>
          {readOnly ? null : <Button variant="link" className="dash-consent-show" testId="dashboard-show-consent" onClick={() => { void refreshNow(card.id); }}>{tr('Pokaż zgodę')}</Button>}
        </div>
      );
    }
    const reason = tr(failReason(last));
    const text = tr('Ostatnie odświeżenie nie powiodło się: {reason}', { reason });
    const details = [text, last.message, new Date(last.at).toLocaleString(language)].filter(Boolean).join('\n');
    return (
      <div className="dash-card-foot">
        <span className="dash-refresh is-failed" title={details}><Icon name="warning" size={12} /><span className="dash-refresh-text">{reason}</span></span>
      </div>
    );
  }
  const refreshed = last?.ok === true && card.bodyFrom === 'script';
  const at = refreshed ? last.at : card.updatedAt;
  const time = formatAgo(language, at, now);
  const refreshing = refreshed ? tr('Odświeżono {time}', { time }) : tr('Zaktualizowano {time}', { time });
  const isStale = refresh !== undefined && (now ?? Date.now()) - at > refresh.everySeconds * 1000 * STALE_INTERVALS;
  return (
    <div className={cx('dash-card-foot', !(refresh && refreshPaused) && !isStale && 'is-quiet')}>
      <span className="dash-owner" title={tr('Dodane przez {owner}', { owner: ownerLabel })}>
        {/* On a narrow card only this mark is left of the owner (dashboard.css). */}
        {ownerProvider ? <ProviderIcon provider={ownerProvider} size={12} /> : <Icon name="agent" size={12} />}
        <span className="dash-owner-name">{ownerLabel}</span>
      </span>
      {projectName ? <ProjectName name={projectName} /> : null}
      {refresh && refreshPaused
        ? <span className="dash-refresh" title={tr('Odświeżanie wstrzymane')}><Icon name="pause" size={12} /><span className="dash-refresh-text">{tr('Odświeżanie wstrzymane')}</span></span>
        : <span className="dash-updated" title={`${refreshing}\n${new Date(at).toLocaleString(language)}`}>
            <span className="dash-time-long">{refreshing}</span>
            <span className="dash-time-short">{formatAgo(language, at, now, 'short')}</span>
          </span>}
    </div>
  );
}

export const CardView = memo(function CardView({ card, ownerLabel, ownerProvider, projectName, readOnly, last = false, now, cols = cardSpan(card).cols, rows = cardSpan(card).rows }: CardViewProps) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const { id, position } = card;
  const fromScript = card.bodyFrom === 'script';
  const box = useRef<HTMLDivElement>(null);
  /** The menu button, while the user writes a request to the agent. */
  const [askFrom, setAskFrom] = useState<HTMLElement | null>(null);

  const remove = async () => {
    const confirmed = await confirm({
      title: tr('Usunąć kartę „{title}”?', { title: card.title }),
      message: tr('Karty nie da się przywrócić. Agent może dodać ją ponownie.'),
      confirmLabel: tr('Usuń kartę'),
      tone: 'danger',
    });
    if (confirmed) await userChange({ kind: 'remove', id });
  };
  const paused = card.refreshPaused === true;
  const refreshItems: MenuItem[] = card.refresh ? [
    { id: 'refresh', label: tr('Odśwież teraz'), icon: 'refresh', disabled: paused, testId: 'dashboard-card-refresh', onSelect: () => { void refreshNow(id); } },
    { id: 'pause', label: tr(paused ? 'Wznów odświeżanie' : 'Wstrzymaj odświeżanie'), icon: paused ? 'play' : 'pause', testId: 'dashboard-card-pause', onSelect: () => { void userChange({ kind: 'pauseRefresh', id, paused: !paused }); } },
    { separator: true },
  ] : [];
  const menu: MenuItem[] | undefined = readOnly ? undefined : [
    { id: 'ask', label: tr('Poproś agenta o zmianę'), icon: 'chat', testId: 'dashboard-card-ask', onSelect: () => setAskFrom(box.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? null) },
    { separator: true },
    ...refreshItems,
    { id: 'earlier', label: tr('Przesuń wcześniej'), icon: 'move-up', disabled: position === 0, testId: 'dashboard-card-earlier', onSelect: () => { void userChange({ kind: 'move', id, position: position - 1 }); } },
    { id: 'later', label: tr('Przesuń dalej'), icon: 'move-down', disabled: last, testId: 'dashboard-card-later', onSelect: () => { void userChange({ kind: 'move', id, position: position + 1 }); } },
    { separator: true },
    { id: 'remove', label: tr('Usuń kartę'), icon: 'trash', danger: true, testId: 'dashboard-card-remove', onSelect: () => { void remove(); } },
  ];

  return (
    <Card
      ref={box}
      className={readOnly ? 'dash-card' : 'dash-card is-movable'}
      testId={`dashboard-card-${id}`}
      role="group"
      aria-label={card.title}
      menu={menu}
      actions={fromScript && card.body.kind === 'text' ? <Badge title={tr('Treść z wyniku skryptu: zwykły tekst, linki nie działają')}>{tr('ze skryptu')}</Badge> : undefined}
      title={<div className="dash-card-title" title={projectName ? `${card.title}\n${projectName}` : card.title}>{card.title}</div>}
    >
      <div className="dash-card-content"><CardBodyView body={card.body} plain={fromScript} cols={cols} rows={rows} label={card.title} /></div>
      <CardFoot card={card} ownerLabel={ownerLabel} ownerProvider={ownerProvider} projectName={projectName} readOnly={readOnly} now={now} />
      {/* The grid (useCardDrag) follows the pointer and the arrow keys on it. */}
      {readOnly ? null : <IconButton icon="resize-corner" size="sm" className="dash-grip" label={tr('Zmień rozmiar: przeciągnij albo użyj strzałek')} testId={`dashboard-grip-${id}`} />}
      {askFrom ? <AskAgentPopover item={card} anchor={askFrom} onClose={() => setAskFrom(null)} /> : null}
    </Card>
  );
});
