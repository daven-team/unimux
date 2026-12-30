// PageHead: the first line of every page. PageFrame has it already; Settings and the page of a new agent, which are no pages of
// the rail, draw it themselves. Not exported from ui/index: it loads with the pages.
import type { ReactNode, Ref } from 'react';
import { IconButton } from './IconButton';
import { useUiText } from './text';
import type { CommonProps } from './types';
import { cx } from './cx';
import './PageHead.css';

export type PageHeadProps = CommonProps & {
  title: string;
  titleId?: string;
  titleTestId?: string;
  /** The heading it is: a page inside another one is an `h2`. */
  as?: 'h1' | 'h2';
  /** The way back, the mark of what the page is about. */
  before?: ReactNode;
  /** Right after the title: views of the page. What stands here keeps its place whatever the end shows. */
  start?: ReactNode;
  /** Filters, the main button, "...": at the right. */
  end?: ReactNode;
  /** The X of a page that stands over the work, always the last thing in the line. */
  close?: { onClose: () => void; disabled?: boolean; testId?: string };
  /** More lines of the head: tabs, a note. */
  children?: ReactNode;
  ref?: Ref<HTMLElement>;
};

export function PageHead({ title, titleId, titleTestId, as: Title = 'h1', before, start, end, close, children, testId, className, ref }: PageHeadProps) {
  const tr = useUiText();
  return (
    <header ref={ref} className={cx('ui-page__head', className)} data-testid={testId}>
      {before}
      <Title id={titleId} className="ui-page__title" data-testid={titleTestId}>{title}</Title>
      {start != null ? <div className="ui-page__start">{start}</div> : null}
      {end != null || close ? (
        <div className="ui-page__end">
          {end}
          {close ? <IconButton icon="close" label={tr('Zamknij')} disabled={close.disabled} testId={close.testId} onClick={close.onClose} /> : null}
        </div>
      ) : null}
      {children}
    </header>
  );
}
