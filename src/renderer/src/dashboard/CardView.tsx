// One card of the Dashboard: its title (the handle to drag it by), a menu with what the user may do, the body and who added it.
import { memo, useRef, useState, type DragEvent } from 'react';
import { CARD_SIZES, type Card as DashboardCard, type CardSize } from '../../../shared/dashboard';
import { formatAgo, type MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Chip } from '../ui/Chip';
import { useConfirm } from '../ui/ConfirmDialog';
import { Icon } from '../ui/Icon';
import type { MenuItem } from '../ui/types';
import { AskAgentPopover } from './AskAgentPopover';
import { CardBodyView } from './cardBodies';
import { refreshNow, userChange } from './dashboardStore';
import { ProjectName } from './ProjectName';
import { failReason } from './scriptText';

const SIZE_LABEL: Readonly<Record<CardSize, MessageKey>> = {
  small: 'Mała', wide: 'Szeroka', tall: 'Wysoka', large: 'Duża', full: 'Pełna szerokość', fullTall: 'Pełny ekran',
};

export interface CardViewProps {
  card: DashboardCard;
  /** The name of the cell, conversation or agent that added the card. */
  ownerLabel: string;
  /** Whose mark stands before the name; none when the provider is not known. */
  ownerProvider?: ProviderId | null;
  /** The project of the card, when the dashboard has more than one. */
  projectName?: string;
  /** Shown without the menu and without dragging. */
  readOnly: boolean;
  /** The last card of the dashboard (it cannot move later). */
  last?: boolean;
  /** The time the ages are counted from. */
  now?: number;
}

/** The title starts the drag; the grid (DashboardView) follows it. */
function dragWholeCard(e: DragEvent<HTMLElement>): void {
  const card = e.currentTarget.closest('.dash-card');
  if (!card) return;
  const box = card.getBoundingClientRect();
  e.dataTransfer.setDragImage(card, e.clientX - box.left, e.clientY - box.top);
}

/** `settings.dashboardScriptsPaused`: the user stopped every script, so no card starts or asks for one. */
const useAllPaused = (): boolean => useStore((st) => st.s.settings.dashboardScriptsPaused) === true;

/** Who added the card, and when it changed or how its refresh goes. A problem takes the whole line: small cards have no room. */
function CardFoot({ card, ownerLabel, ownerProvider, projectName, readOnly, now }: Omit<CardViewProps, 'last'>) {
  const { tr, language } = useI18n();
  const allPaused = useAllPaused();
  const { refresh, lastRefresh } = card;
  const refreshPaused = card.refreshPaused || allPaused;
  const last = refresh ? lastRefresh : undefined;
  if (last && !last.ok && !refreshPaused) {
    if (last.kind === 'consent') {
      return (
        <div className="dash-card-foot">
          <span className="dash-refresh is-consent"><Icon name="shield" size={12} /><span className="dash-refresh-text">{tr('Wymaga zgody')}</span></span>
          {readOnly ? null : <Button variant="link" className="dash-consent-show" testId="dashboard-show-consent" onClick={() => { void refreshNow(card.id); }}>{tr('Pokaż zgodę')}</Button>}
        </div>
      );
    }
    const text = tr('Ostatnie odświeżenie nie powiodło się: {reason}', { reason: tr(failReason(last)) });
    const details = [text, last.message, new Date(last.at).toLocaleString(language)].filter(Boolean).join('\n');
    return (
      <div className="dash-card-foot">
        <span className="dash-refresh is-failed" title={details}><Icon name="warning" size={12} /><span className="dash-refresh-text">{text}</span></span>
      </div>
    );
  }
  const refreshed = last?.ok === true && card.bodyFrom === 'script';
  const at = refreshed ? last.at : card.updatedAt;
  const time = formatAgo(language, at, now);
  const refreshing = refreshed ? tr('Odświeżono {time}', { time }) : tr('Zaktualizowano {time}', { time });
  return (
    <div className="dash-card-foot">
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

export const CardView = memo(function CardView({ card, ownerLabel, ownerProvider, projectName, readOnly, last = false, now }: CardViewProps) {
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
  const allPaused = useAllPaused();
  const paused = card.refreshPaused === true;
  const refreshItems: MenuItem[] = card.refresh ? [
    { id: 'refresh', label: tr('Odśwież teraz'), icon: 'refresh', disabled: paused || allPaused, testId: 'dashboard-card-refresh', onSelect: () => { void refreshNow(id); } },
    { id: 'pause', label: tr(paused ? 'Wznów odświeżanie' : 'Wstrzymaj odświeżanie'), icon: paused ? 'play' : 'pause', testId: 'dashboard-card-pause', onSelect: () => { void userChange({ kind: 'pauseRefresh', id, paused: !paused }); } },
    { separator: true },
  ] : [];
  const menu: MenuItem[] | undefined = readOnly ? undefined : [
    { id: 'ask', label: tr('Poproś agenta o zmianę'), icon: 'chat', testId: 'dashboard-card-ask', onSelect: () => setAskFrom(box.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? null) },
    { separator: true },
    ...refreshItems,
    {
      id: 'size', label: tr('Rozmiar'), icon: 'maximize', testId: 'dashboard-card-size',
      submenu: CARD_SIZES.map((size) => ({
        id: size, label: tr(SIZE_LABEL[size]), checked: size === card.size, testId: `dashboard-card-size-${size}`,
        onSelect: () => { if (size !== card.size) void userChange({ kind: 'resize', id, size }); },
      })),
    },
    { id: 'earlier', label: tr('Przesuń wcześniej'), icon: 'move-up', disabled: position === 0, testId: 'dashboard-card-earlier', onSelect: () => { void userChange({ kind: 'move', id, position: position - 1 }); } },
    { id: 'later', label: tr('Przesuń dalej'), icon: 'move-down', disabled: last, testId: 'dashboard-card-later', onSelect: () => { void userChange({ kind: 'move', id, position: position + 1 }); } },
    { separator: true },
    { id: 'remove', label: tr('Usuń kartę'), icon: 'trash', danger: true, testId: 'dashboard-card-remove', onSelect: () => { void remove(); } },
  ];

  return (
    <Card
      ref={box}
      className="dash-card"
      testId={`dashboard-card-${id}`}
      role="group"
      aria-label={card.title}
      menu={menu}
      actions={fromScript && card.body.kind === 'text' ? <Chip icon="terminal" className="dash-script" title={tr('Treść z wyniku skryptu: zwykły tekst, linki nie działają')}>{tr('ze skryptu')}</Chip> : undefined}
      title={<div className={readOnly ? 'dash-card-title' : 'dash-card-title is-handle'} title={projectName ? `${card.title}\n${projectName}` : card.title} draggable={readOnly ? undefined : true} onDragStart={readOnly ? undefined : dragWholeCard}>{card.title}</div>}
    >
      <div className="dash-card-content"><CardBodyView body={card.body} plain={fromScript} size={card.size} label={card.title} /></div>
      <CardFoot card={card} ownerLabel={ownerLabel} ownerProvider={ownerProvider} projectName={projectName} readOnly={readOnly} now={now} />
      {askFrom ? <AskAgentPopover item={card} anchor={askFrom} onClose={() => setAskFrom(null)} /> : null}
    </Card>
  );
});
