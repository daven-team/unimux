/** One ready thing: its whole text, what it may do and where it goes, and adding it. */
import { useEffect, useRef, type ReactNode } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { Button, Callout, Dialog } from '../ui';
import { Facts } from '../ui/Facts';
import type { StarterItem } from './types';
import './starterGallery.css';

export interface PreviewProps<T extends StarterItem> {
  item: T;
  projectId: string | null;
  onClose: () => void;
}

interface FrameProps extends Pick<PreviewProps<StarterItem>, 'item' | 'onClose'> {
  facts: readonly { label: MessageKey; value: ReactNode }[];
  /** Its face, before the line about it. */
  media?: ReactNode;
  /** What the user chooses before the item is added. */
  children?: ReactNode;
  /** A choice that may find the item in one place and not in another, so it stays in both. */
  choice?: ReactNode;
  notice?: ReactNode;
  /** Where the item is, once the user has it. */
  added: string | null;
  actions: ReactNode;
  isBusy?: boolean;
  textTitle: MessageKey;
  text: ReactNode;
}

export function PreviewFrame({ item, onClose, media, facts, children, choice, notice, added, actions, isBusy = false, textTitle, text }: FrameProps) {
  const { tr } = useI18n();
  const foot = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const isAdded = added !== null;
  const wasAdded = useRef(isAdded);
  // The button that added it is gone: the next step takes the focus. Another choice keeps it.
  useEffect(() => {
    if (isAdded && !wasAdded.current && !form.current?.contains(document.activeElement)) foot.current?.querySelector<HTMLElement>('button:last-child')?.focus();
    wasAdded.current = isAdded;
  }, [isAdded]);
  return (
    <Dialog
      open
      size="lg"
      title={tr(item.title)}
      testId="gallery-preview"
      className="starter-preview"
      initialFocus="dialog"
      dismissable={!isBusy}
      onClose={onClose}
      footer={<div ref={foot} className="starter-preview__actions"><Button disabled={isBusy} onClick={onClose} testId="gallery-close">{tr('Zamknij')}</Button>{actions}</div>}
    >
      <div className="starter-preview__body">
        <div className="starter-preview__head">{media}<p className="starter-preview__about">{tr(item.about)}</p></div>
        <div role="status">
          {isAdded && <Callout tone="ok" title={tr('Już dodane')} testId="gallery-added"><span className="starter-preview__path">{added}</span></Callout>}
        </div>
        {notice}
        {((!isAdded && children) || choice) && <div ref={form} className="starter-preview__form">{!isAdded && children}{choice}</div>}
        <Facts className="starter-preview__facts" items={facts.map(({ label, value }) => ({ label: tr(label), value: typeof value === 'string' ? <>{value}</> : value }))} />
        <section className="starter-preview__content" aria-label={tr(textTitle)} tabIndex={0} data-testid="gallery-text">
          <h3 className="starter-preview__heading">{tr(textTitle)}</h3>
          {text}
        </section>
      </div>
    </Dialog>
  );
}
