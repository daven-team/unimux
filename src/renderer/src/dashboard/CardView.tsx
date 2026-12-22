// One card of the Dashboard: its title (the handle to drag it by), a menu with what the user may do, the body and who added it.
import { memo, useRef, useState, type DragEvent } from 'react';
import { CARD_SIZES, type Card as DashboardCard, type CardSize } from '../../../shared/dashboard';
import { formatAgo, type MessageKey } from '../../../shared/i18n';
import type { ProviderId } from '../../../shared/providers';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { Card } from '../ui/Card';
import { Chip } from '../ui/Chip';
import { useConfirm } from '../ui/ConfirmDialog';
import type { MenuItem } from '../ui/types';
import { AskAgentPopover } from './AskAgentPopover';
import { CardBodyView } from './cardBodies';
import { userChange } from './dashboardStore';

const SIZE_LABEL: Readonly<Record<CardSize, MessageKey>> = {
  small: 'Mała', wide: 'Szeroka', tall: 'Wysoka', large: 'Duża', full: 'Pełna szerokość', fullTall: 'Pełny ekran',
};

export interface CardViewProps {
  card: DashboardCard;
  /** The name of the cell, conversation or agent that added the card. */
  ownerLabel: string;
  /** Whose mark stands before the name; none when the provider is not known. */
  ownerProvider?: ProviderId | null;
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

export const CardView = memo(function CardView({ card, ownerLabel, ownerProvider, readOnly, last = false, now }: CardViewProps) {
  const { tr, language } = useI18n();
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
  const menu: MenuItem[] | undefined = readOnly ? undefined : [
    { id: 'ask', label: tr('Poproś agenta o zmianę'), icon: 'chat', testId: 'dashboard-card-ask', onSelect: () => setAskFrom(box.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? null) },
    { separator: true },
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
      title={<div className={readOnly ? 'dash-card-title' : 'dash-card-title is-handle'} title={card.title} draggable={readOnly ? undefined : true} onDragStart={readOnly ? undefined : dragWholeCard}>{card.title}</div>}
    >
      <div className="dash-card-content"><CardBodyView body={card.body} plain={fromScript} size={card.size} label={card.title} /></div>
      <div className="dash-card-foot">
        <span className="dash-owner" title={tr('Dodane przez {owner}', { owner: ownerLabel })}>
          {ownerProvider ? <ProviderIcon provider={ownerProvider} size={12} /> : null}
          <span className="dash-owner-name">{ownerLabel}</span>
        </span>
        <span className="dash-updated" title={new Date(card.updatedAt).toLocaleString(language)}>
          {tr('Zaktualizowano {time}', { time: formatAgo(language, card.updatedAt, now) })}
        </span>
      </div>
      {askFrom ? <AskAgentPopover card={card} anchor={askFrom} onClose={() => setAskFrom(null)} /> : null}
    </Card>
  );
});
