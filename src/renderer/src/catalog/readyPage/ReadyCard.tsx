/** The cards of the page: a grid of them under its heading, and the card of one ready thing. */
import { useId, type PointerEvent, type ReactNode } from 'react';
import type { MessageKey } from '../../../../shared/i18n';
import { AgentAvatar } from '../../agent/AgentAvatar';
import { useI18n } from '../../i18n';
import type { ReadyCategory, StarterAgent, StarterSkill } from '../../starterGallery/types';
import { Button } from '../../ui/Button';
import { Clip } from '../../ui/Clip';
import { Icon } from '../../ui/Icon';
import { Item, ItemGlyph } from '../../ui/Item';
import { PanelList } from '../../ui/Panel';
import './readyPage.css';

export type ReadyItem = StarterAgent | StarterSkill;

/** What the ready ones are for, in the order of the page. */
export const CATEGORIES: readonly { id: ReadyCategory; label: MessageKey }[] = [
  { id: 'code', label: 'Kod' },
  { id: 'pages', label: 'Strony i wygląd' },
  { id: 'texts', label: 'Teksty' },
  { id: 'data', label: 'Dane' },
  { id: 'everyday', label: 'Na co dzień' },
  { id: 'work', label: 'Praca i agenci' },
];

/** The line of a card. */
export const lineOf = (item: ReadyItem): MessageKey => (item.kind === 'agent' ? item.job : item.about);

/** A heading and its cards. */
export function Shelf({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  const heading = useId();
  return (
    <section className="ready-shelf" aria-labelledby={heading} data-testid={testId}>
      <h2 id={heading} className="ui-page__part">{title}</h2>
      <PanelList ariaLabel={title} className="ready-shelf__cards">{children}</PanelList>
    </section>
  );
}

/** The text under a title: two lines of it, and the whole in a tooltip while it is cut. */
export function Lines({ children, className }: { children: string; className?: string }) {
  const onPointerEnter = ({ currentTarget: el }: PointerEvent<HTMLSpanElement>) => {
    const box = el.parentElement;
    const isCut = box !== null && box.scrollHeight > box.clientHeight + 1;
    // As in Clip: the tooltip host may hold the title of an earlier visit, and an empty one takes its place.
    if (isCut || el.hasAttribute('title') || el.hasAttribute('data-mc-title')) el.title = isCut ? children : '';
  };
  return <span className={className} onPointerEnter={onPointerEnter}>{children}</span>;
}

/** The face or the icon of a ready thing. */
export const ReadyMedia = ({ item }: { item: ReadyItem }) => (item.kind === 'agent'
  ? <AgentAvatar agent={{ face: item.face, color: item.color, provider: 'claude', builtin: false }} size="list" />
  : <ItemGlyph icon={item.icon} />);

interface ReadyCardProps {
  item: ReadyItem;
  /** It was added since the page was opened, so it stays where it was pressed. */
  isAdded: boolean;
  isBusy: boolean;
  onShow: () => void;
  onAdd: () => void;
}

export function ReadyCard({ item, isAdded, isBusy, onShow, onAdd }: ReadyCardProps) {
  const { tr } = useI18n();
  const title = tr(item.title);
  return (
    <Item
      density="card"
      keepsActions
      testId={`starter-${item.id}`}
      media={<ReadyMedia item={item} />}
      title={<Clip>{title}</Clip>}
      description={<Lines>{tr(lineOf(item))}</Lines>}
      meta={isAdded ? <><Icon name="check" size={14} /><span data-testid={`starter-has-${item.id}`}>{tr('Dodano')}</span></> : undefined}
      onClick={onShow}
      actions={isAdded ? undefined : (
        <Button
          size="sm"
          className="ready-card__add"
          loading={isBusy}
          aria-label={`${tr('Dodaj')}: ${title}`}
          testId={`starter-add-${item.id}`}
          onClick={(e) => {
            // The button goes once it is added; the card stays.
            e.currentTarget.closest<HTMLElement>('.ui-item')?.focus({ preventScroll: true });
            onAdd();
          }}
        >
          {tr('Dodaj')}
        </Button>
      )}
    />
  );
}

interface ReadyShelvesProps<T extends ReadyItem> {
  items: readonly T[];
  added: Readonly<Record<string, string>>;
  adding: readonly string[];
  onShow: (item: T) => void;
  onAdd: (item: T) => void;
}

/** The ready ones by what they are for; what has nothing to show has no heading. */
export function ReadyShelves<T extends ReadyItem>({ items, added, adding, onShow, onAdd }: ReadyShelvesProps<T>) {
  const { tr } = useI18n();
  return CATEGORIES.map(({ id, label }) => {
    const own = items.filter((item) => item.category === id);
    return own.length > 0 && (
      <Shelf key={id} title={tr(label)} testId={`ready-${id}`}>
        {own.map((item) => (
          <ReadyCard key={item.id} item={item} isAdded={item.id in added} isBusy={adding.includes(item.id)} onShow={() => onShow(item)} onAdd={() => onAdd(item)} />
        ))}
      </Shelf>
    );
  });
}
