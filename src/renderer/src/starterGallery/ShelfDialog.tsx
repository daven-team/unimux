/** The ready things of one kind to choose from. */
import { Dialog, PanelList } from '../ui';
import { StarterRow } from './StarterRow';
import type { StarterItem } from './types';

interface ShelfDialogProps<T extends StarterItem> {
  title: string;
  items: readonly T[];
  isAdded: (item: T) => boolean;
  onShow: (item: T) => void;
  onAdd?: (item: T) => void;
  onClose: () => void;
}

export function ShelfDialog<T extends StarterItem>({ title, items, isAdded, onShow, onAdd, onClose }: ShelfDialogProps<T>) {
  return (
    <Dialog open size="md" title={title} testId="shelf" initialFocus="dialog" onClose={onClose}>
      <PanelList ariaLabel={title} className="starter-list">
        {items.map((item) => (
          <StarterRow
            key={item.id}
            item={item}
            isAdded={isAdded(item)}
            onShow={() => onShow(item)}
            onAdd={onAdd && ((row) => {
              onAdd(item);
              // The button that was pressed goes.
              row?.focus();
            })}
          />
        ))}
      </PanelList>
    </Dialog>
  );
}
