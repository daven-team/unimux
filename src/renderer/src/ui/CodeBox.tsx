import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IconButton } from './IconButton';
import { useUiText } from './text';
import type { CommonProps } from './types';
import { cx } from './cx';
import './CodeBox.css';

const COPIED_MS = 1500;

export type CodeBoxProps = CommonProps & {
  /** The command, the output or the file as it is; line breaks stay. */
  children: ReactNode;
  /** What it is, for a screen reader. A box that can scroll needs one: with it the keys reach it. */
  label?: string;
  /** Copies the text; its button stands in the corner and says that it is done. */
  onCopy?: () => void;
  /** It stands on the page itself, not on a card: it gets a hairline. */
  onPage?: boolean;
  /** It fills a card without padding from edge to edge. */
  flush?: boolean;
};

/** Code, a command or the raw words of a program: mono on --surface-code, one look everywhere. */
export function CodeBox({ children, label, onCopy, onPage = false, flush = false, testId, className }: CodeBoxProps) {
  const tr = useUiText();
  const [isCopied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    onCopy?.();
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
  };
  return (
    <div className={cx('ui-code-box', onPage && 'ui-code-box--page', flush && 'ui-code-box--flush', onCopy && 'ui-code-box--copy', className)} data-testid={testId}>
      <pre className="ui-code-box__text" {...(label ? { tabIndex: 0, role: 'group', 'aria-label': label } : undefined)}>{children}</pre>
      {onCopy ? <IconButton icon={isCopied ? 'check' : 'copy'} label={isCopied ? tr('Skopiowano') : tr('Kopiuj')} size="sm" className="ui-code-box__copy" onClick={copy} /> : null}
      {onCopy ? <span className="sr-only" role="status">{isCopied ? tr('Skopiowano') : ''}</span> : null}
    </div>
  );
}
