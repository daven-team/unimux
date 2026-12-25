// What a view draws into the right panel from its own place: the state stays in the view, and the content is in an element
// that the panel takes in while it is in front, so nothing in it is lost while the panel is somewhere else or closed.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { RightDetail } from '../../../shared/rightPanel';
import { HISTORY_SLOT, isTabShown, leaveDetail, setSlot, showDetail, useFrame, useRightPanel, type DetailHooks } from './rightPanelStore';

function useSlot(key: string): HTMLElement {
  const [element] = useState(() => {
    const el = document.createElement('div');
    el.className = 'right-panel__slot';
    return el;
  });
  useLayoutEffect(() => {
    setSlot(key, element);
    return () => setSlot(key, null);
  }, [key, element]);
  return element;
}

/** A detail for as long as it is mounted. */
export function DetailSlot({ owner, kind, id, title, children, ...hooks }: RightDetail & DetailHooks & { children: ReactNode }) {
  const element = useSlot(owner);
  const latest = useRef(hooks);
  latest.current = hooks;
  useLayoutEffect(
    () => showDetail({ owner, kind, id, title }, { isDirty: () => latest.current.isDirty?.() === true, onClose: () => latest.current.onClose?.() }),
    [owner, kind, id, title],
  );
  useLayoutEffect(() => () => leaveDetail(owner), [owner]);
  // From the first time that the panel takes the element in: only then a field in it can take the focus.
  const isPlaced = useRightPanel((st) => owner in st.placed);
  const isStarted = useRef(false);
  isStarted.current ||= isPlaced;
  return isStarted.current && createPortal(children, element);
}

/** The tab `Historia` of the SQL editor in front. */
export function HistorySlot({ children }: { children: ReactNode }) {
  const element = useSlot(HISTORY_SLOT);
  return useFrame((frame) => isTabShown(frame, 'history')) && createPortal(children, element);
}
