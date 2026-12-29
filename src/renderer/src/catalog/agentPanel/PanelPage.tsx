/** A page of the panel: an arrow back, its name and what it is about. Escape goes back as the arrow does. */
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { IconButton } from '../../ui/IconButton';

export interface PanelPageProps {
  title: string;
  /** What could not be read or saved. */
  notice?: ReactNode;
  /** The button that ends the page; most of them save by themselves. */
  foot?: ReactNode;
  /** The one thing on it has the whole page and scrolls by itself. */
  isWhole?: boolean;
  /** The user opened it now, so the focus goes there: to `data-first-focus`, else to the arrow. */
  takesFocus?: boolean;
  testId?: string;
  onBack: () => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  children: ReactNode;
}

export function PanelPage({ title, notice, foot, isWhole = false, takesFocus = true, testId = 'agent-panel-page', onBack, onKeyDown, children }: PanelPageProps) {
  const { tr } = useI18n();
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (takesFocus) (page.current!.querySelector<HTMLElement>('[data-first-focus]') ?? page.current!.querySelector<HTMLElement>('button'))?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  function onKey(e: KeyboardEvent): void {
    onKeyDown?.(e);
    if (e.defaultPrevented || e.key !== 'Escape') return;
    // The next one closes the panel, where it lies over the chat.
    e.preventDefault();
    e.stopPropagation();
    onBack();
  }
  return (
    <div ref={page} className="agent-panel-page" data-testid={testId} onKeyDown={onKey}>
      <div className="agent-panel-page__head">
        <IconButton icon="chevron-left" size="sm" label={tr('Wróć')} testId="agent-panel-back" onClick={onBack} />
        <h3 className="agent-panel-page__title">{title}</h3>
      </div>
      {isWhole ? <>{notice && <div className="agent-panel-page__notice">{notice}</div>}{children}</> : (
        <div className="agent-panel-page__body ui-scroll-edges ui-scroll-edges--top">{notice}{children}</div>
      )}
      {foot && <div className="agent-panel-page__foot" data-keeps-clear="">{foot}</div>}
    </div>
  );
}
