/** The title of a thread as a field: Enter or leaving it saves, Esc does not. */
import { useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../i18n';
import { Input } from '../ui/Input';

interface RenameFieldProps {
  title: string;
  className?: string;
  testId: string;
  /** `null`: the title stays as it was. `isByKey`: the field had the focus until now, so something else has to take it. */
  onDone: (title: string | null, isByKey: boolean) => void;
}

export function RenameField({ title, className, testId, onDone }: RenameFieldProps) {
  const { tr } = useI18n();
  const [text, setText] = useState(title);
  // Closing the field also takes the focus from it.
  const isDone = useRef(false);

  function finish(next: string | null, isByKey: boolean): void {
    if (isDone.current) return;
    isDone.current = true;
    const wanted = next?.trim();
    onDone(wanted && wanted !== title ? wanted : null, isByKey);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    finish(e.key === 'Enter' ? text : null, true);
  }

  return (
    <Input
      className={className}
      value={text}
      autoFocus
      aria-label={tr('Zmień nazwę')}
      testId={testId}
      onChange={setText}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={onKeyDown}
      onBlur={() => finish(text, false)}
    />
  );
}
