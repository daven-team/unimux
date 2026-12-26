// What the content of the right panel puts into the head of the panel: a word after the name (the type of a value) and the
// items of "...". It is drawn from the content, so it knows its state, and it goes with it.
import { type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Clip } from '../ui/Clip';
import { MoreButton } from '../ui/MoreButton';
import type { MenuItem } from '../ui/types';
import { useRightPanel } from './rightPanelStore';

export function RightHead({ remark, more }: { remark?: ReactNode; more?: readonly MenuItem[] }) {
  const head = useRightPanel((st) => st.head);
  if (!head) return null;
  return createPortal(<>
    {remark != null && <Clip className="right-panel__remark">{remark}</Clip>}
    <span className="right-panel__space" />
    <MoreButton items={more} size="sm" testId="right-panel-more" />
  </>, head);
}
