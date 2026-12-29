// PageFrame: the frame of every page of the rail. A title, at most one main button, "..." for the rest, and one look for each
// state a page can be in. It scrolls with its host (RailViewHost), head included. Not exported from ui/index: pages load on
// demand, and so does this.
import type { HTMLAttributes, ReactNode, Ref } from 'react';
import { ActionButton } from './ActionButton';
import { Icon } from './Icon';
import { MoreButton } from './MoreButton';
import { Problem } from './Problem';
import { Skeleton } from './Skeleton';
import { useUiText } from './text';
import { WindowTabs, type WindowTab } from './WindowTabs';
import type { Action, CommonProps, MenuItem } from './types';
import { cx } from './cx';
import './PageFrame.css';

/** The screen of a page that has nothing to show yet: a drawing, one or two short lines and the one button that changes it. */
type EmptyScreen = {
  title: string;
  /** One sentence. */
  text?: string;
  /** A PageArt; it goes when the window is low and `content` needs the room. */
  art?: ReactNode;
  /** A large quiet drawing across the whole page, behind the words. */
  behind?: ReactNode;
  /** A field, examples: another way to fill the page than the button. */
  content?: ReactNode;
};

export type PageState =
  /** Not read yet. `shape`: skeletons in the shape of what comes, else three rows. */
  | { kind: 'loading'; shape?: ReactNode }
  /** Reading failed; `text` where another sentence says more than "Nie udało się wczytać tego widoku.". */
  | { kind: 'error'; onRetry: () => void; text?: string; raw?: string | null; onCopyDiagnostics?: () => void }
  | EmptyScreen & { kind: 'empty'; action?: Action }
  /** The page needs a project, or a signed-in provider: its button is the way there, never a grey one. */
  | EmptyScreen & { kind: 'noProject' | 'signedOut'; action: Action };

type NativeSectionProps = Omit<HTMLAttributes<HTMLElement>, 'className' | 'style' | 'children' | 'title'>;

export type PageFrameProps = CommonProps & NativeSectionProps & {
  title: string;
  /** The open things of the page (its cards and each page an agent made), only with two or more. */
  tabs?: { value: string; tabs: readonly WindowTab[]; onChange: (id: string) => void; ariaLabel: string; testId?: string };
  /**
   * Filters and periods, between the title and the main button. They stay on an `empty` page, else a filter that finds
   * nothing would take the way back with it: leave them out while there is nothing to filter at all.
   */
  controls?: ReactNode;
  /** The one main button. An empty page has its button in the middle and one that failed has "Spróbuj ponownie": neither draws
   *  it, nor does one that is loading and may turn out to be empty. */
  primary?: Action;
  /** The settings of the page and what is needed once a day. */
  more?: readonly MenuItem[];
  moreTestId?: string;
  /** Data of a newer version, a folder that cannot be written: one quiet line, and no button that would fail (the way to a
   *  project or a sign-in stays). */
  readOnly?: string | null;
  /** Lines about the page over whatever it shows, in every state: that something is paused, with the way back. */
  notice?: ReactNode;
  /** `list` 760 px, `wide` 1080 px, `full` as wide as the work. */
  width?: 'list' | 'wide' | 'full';
  /** Without a state the page shows its children. */
  state?: PageState | null;
  children?: ReactNode;
  ref?: Ref<HTMLElement>;
};

function Loading({ shape }: { shape?: ReactNode }) {
  if (shape != null) return shape;
  return (
    <div className="ui-page__loading">
      <Skeleton height={48} radius="lg" />
      <div aria-hidden="true"><Skeleton height={48} radius="lg" /></div>
      <div aria-hidden="true"><Skeleton height={48} radius="lg" /></div>
    </div>
  );
}

export function PageFrame({ title, tabs, controls, primary, more, moreTestId, readOnly, notice, width = 'wide', state, children, testId, className, ref, ...rest }: PageFrameProps) {
  const tr = useUiText();
  const empty = state && state.kind !== 'loading' && state.kind !== 'error' ? state : null;
  const isBlocked = state?.kind === 'noProject' || state?.kind === 'signedOut';
  const action = readOnly && !isBlocked ? undefined : empty?.action;
  const content = readOnly ? null : empty?.content;
  return (
    <section {...rest} ref={ref} className={cx('ui-page', className)} data-width={width} data-page-state={state?.kind ?? 'ready'} data-testid={testId}>
      {empty?.behind != null ? <div className="ui-page__behind" aria-hidden="true">{empty.behind}</div> : null}
      <header className="ui-page__head">
        <h1 className="ui-page__title">{title}</h1>
        <div className="ui-page__end">
          {controls != null && !isBlocked ? <div className="ui-page__controls">{controls}</div> : null}
          <div className="ui-page__buttons">
            {primary && !state && !readOnly ? <ActionButton action={primary} variant="primary" collapses /> : null}
            <MoreButton items={more} testId={moreTestId} />
          </div>
        </div>
        {tabs && tabs.tabs.length > 1 ? <WindowTabs {...tabs} className="ui-page__tabs" /> : null}
        {readOnly ? <p className="ui-page__note"><Icon name="info" size={14} />{readOnly}</p> : null}
      </header>
      {notice != null ? <div className="ui-page__notice">{notice}</div> : null}
      {empty ? (
        <div className={cx('ui-page__empty', content != null && 'has-content')}>
          {empty.art}
          <h2 className="ui-page__empty-title">{empty.title}</h2>
          {empty.text ? <p className="ui-page__empty-text">{empty.text}</p> : null}
          {action ? <ActionButton action={action} variant="primary" size="lg" className="ui-page__empty-action" /> : null}
          {content != null ? <div className="ui-page__empty-content">{content}</div> : null}
        </div>
      ) : (
        <div className="ui-page__body">
          {state?.kind === 'loading' ? <Loading shape={state.shape} />
            : state?.kind === 'error' ? <Problem raw={state.raw} onCopyDiagnostics={state.onCopyDiagnostics} action={{ label: tr('Spróbuj ponownie'), onClick: state.onRetry }}>{state.text ?? tr('Nie udało się wczytać tego widoku.')}</Problem>
              : children}
        </div>
      )}
    </section>
  );
}
