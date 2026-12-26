import { Fragment, isValidElement, useRef, useState, type HTMLAttributes, type ReactElement, type ReactNode, type Ref } from 'react';
import { ActionButton } from './ActionButton';
import { Clip } from './Clip';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import type { IconName } from './icons/registry';
import { MoreButton } from './MoreButton';
import type { Action, CommonProps, MenuItem } from './types';
import { cx } from './cx';
import './WorkHead.css';

type NativeDivProps = Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'children' | 'title'>;

/** What stands in front of the path: an icon, a dot in a colour of the user, or a small drawing (a face, the kind of a database). */
export type HeadMark = IconName | { dot: string } | ReactElement;

/** One part of "where I am"; with `onClick` it leads back there. */
export type HeadStep = string | { label: string; onClick?: () => void; testId?: string; /** More than the name says (a whole path); without it a cut name is its own tooltip. */ title?: string };

export type WorkHeadProps = CommonProps & NativeDivProps & {
  mark?: HeadMark;
  /** Where I am, the thing itself last. The parts before it give up their room first; in a narrow work a long path is the first, "..." and the last. */
  path: readonly HeadStep[];
  /** One state, if there is one ("Tylko odczyt"). */
  state?: ReactNode;
  /** A field or a switch that belongs to the thing (a filter, preview or source), before the action. The head gives a field its width. */
  children?: ReactNode;
  /** A field that narrows the thing down. In a narrow work it is a button that opens it in a row of its own; one that is `isSet` always shows. */
  filter?: { label: string; isSet: boolean; field: ReactNode };
  /** The one main action. `primary` fills it: at most one filled button in a view. */
  action?: Action & { primary?: boolean };
  /** Everything needed once a day; no items, no "...". */
  more?: readonly MenuItem[];
  moreTestId?: string;
  ref?: Ref<HTMLDivElement>;
};

function Mark({ mark }: { mark: HeadMark }) {
  if (typeof mark === 'string') return <Icon name={mark} size={16} />;
  if (isValidElement(mark)) return mark;
  return <span className="ui-work-head__dot" data-user-color="" style={{ background: (mark as { dot: string }).dot }} />;
}

/** Parts of the path behind one "...", with the ways back in its menu. Drawn only where the CSS says there is no room. */
function FoldedSteps({ steps }: { steps: readonly HeadStep[] }) {
  const items = steps.map((step, i): MenuItem => {
    const { label, onClick } = typeof step === 'string' ? { label: step, onClick: undefined } : step;
    return { id: String(i), label, disabled: !onClick, onSelect: onClick };
  });
  return <MoreButton items={items} label={steps.map((step) => (typeof step === 'string' ? step : step.label)).join(' / ')} size="sm" className="ui-work-head__folded" />;
}

/** The first row of the work: what it is and where, one state, one action, and "..." for the rest. */
export function WorkHead({ mark, path, state, children, filter, action, more, moreTestId, testId, className, ref, ...rest }: WorkHeadProps) {
  // Whose the thing is always stays (production is never taken for the local one), so only what is between folds. Beside a field
  // even one part is too much for a narrow work; a filter is no such field, there it is a button.
  const between = path.length > 2 ? 1 : 0;
  const folds = between > 0 || (path.length > 1 && children != null && children !== false);
  const [isOpen, setOpen] = useState(false);
  const field = useRef<HTMLSpanElement>(null);
  const shows = isOpen || filter?.isSet === true;
  const toggle = () => {
    setOpen(!shows);
    // Shown only now: the field cannot take the focus before that is drawn.
    if (!shows) requestAnimationFrame(() => field.current?.querySelector('input')?.focus());
  };
  return (
    <div {...rest} ref={ref} className={cx('ui-work-head', folds && 'ui-work-head--folds', filter && shows && 'is-filtering', className)} data-testid={testId}>
      <div className="ui-work-head__row">
        {mark ? <span className="ui-work-head__mark" aria-hidden="true"><Mark mark={mark} /></span> : null}
        <h2 className="ui-work-head__path">
          {path.map((step, i) => {
            const { label, onClick, testId: stepId, title } = typeof step === 'string' ? { label: step, onClick: undefined, testId: undefined, title: undefined } : step;
            return (
              <Fragment key={i}>
                {i > 0 ? <Icon name="chevron-right" size={12} className="ui-work-head__sep" /> : null}
                {folds && i === between ? <FoldedSteps steps={path.slice(between, -1)} /> : null}
                {onClick
                  ? <button type="button" className="ui-work-head__step is-link" data-testid={stepId} onClick={onClick}><Clip>{label}</Clip></button>
                  : <span className="ui-work-head__step" data-testid={stepId} title={title}>{title ? <span className="ui-clip">{label}</span> : <Clip>{label}</Clip>}</span>}
              </Fragment>
            );
          })}
        </h2>
        {state != null && state !== false && state !== '' ? <Clip className="ui-work-head__state">{state}</Clip> : null}
        <span className="ui-work-head__space" />
        {filter ? <>
          <span ref={field} className="ui-work-head__filter">{filter.field}</span>
          <IconButton icon="search" label={filter.label} aria-expanded={shows} className="ui-work-head__filter-button" onClick={toggle} />
        </> : null}
        <div className="ui-work-head__controls">{children}</div>
        {action ? <ActionButton action={action} variant={action.primary ? 'primary' : 'ghost'} collapses /> : null}
        <MoreButton items={more} testId={moreTestId} />
      </div>
    </div>
  );
}
