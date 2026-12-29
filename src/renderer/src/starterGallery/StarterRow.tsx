/** One ready thing of a list: what it is called, what the user gets, and the button that takes it. A click on the row shows all of it. */
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { Clip } from '../ui/Clip';
import { ITEM_FOCUS_ATTR } from '../ui/Panel';
import { Item } from '../ui/Item';
import type { StarterItem } from './types';
import './starterGallery.css';

/** The row that something inside it was pressed in. */
export const rowOf = (el: Element): HTMLElement | null => el.closest<HTMLElement>(`[${ITEM_FOCUS_ATTR}]`);

export interface StarterRowProps {
  item: StarterItem;
  isAdded?: boolean;
  isBusy?: boolean;
  onShow: () => void;
  /** Without it the row only shows the thing: it needs a choice first. */
  onAdd?: (row: HTMLElement | null) => void;
}

export function StarterRow({ item, isAdded = false, isBusy = false, onShow, onAdd }: StarterRowProps) {
  const { tr } = useI18n();
  const title = tr(item.title);
  return (
    <Item
      density="two"
      keepsActions
      testId={`starter-${item.id}`}
      title={<Clip>{title}</Clip>}
      description={<Clip>{tr(item.about)}</Clip>}
      meta={isAdded ? <span data-testid={`starter-has-${item.id}`}>{tr('Już dodane')}</span> : undefined}
      onClick={() => onShow()}
      actions={!isAdded && onAdd && (
        <Button size="sm" loading={isBusy} aria-label={`${tr('Dodaj')}: ${title}`} testId={`starter-add-${item.id}`} onClick={(e) => onAdd(rowOf(e.currentTarget))}>{tr('Dodaj')}</Button>
      )}
    />
  );
}
