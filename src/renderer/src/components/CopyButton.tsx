import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { Button, type ButtonProps } from '../ui';

const SHOWN_MS = 1500;

/** Whether something was copied a moment ago, and what to call when it is. */
export function useCopied(): [boolean, () => void] {
  const [isCopied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return [isCopied, () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), SHOWN_MS);
    setCopied(true);
  }];
}

/** Copies `text` and says so itself for a moment, in place of a notice. `text` may copy on its own and answer whether it did. */
export function CopyButton({ text, children, icon, ...rest }: Omit<ButtonProps, 'onClick'> & { text: string | (() => Promise<boolean>) }) {
  const { tr } = useI18n();
  const [isCopied, noteCopied] = useCopied();
  const copy = async (): Promise<void> => {
    if (typeof text === 'string') window.mc.clipboardWrite(text);
    else if (!await text()) return;
    noteCopied();
  };
  return <Button {...rest} icon={isCopied ? 'check' : icon} onClick={() => void copy()}>{isCopied ? tr('Skopiowano') : children ?? tr('Kopiuj')}</Button>;
}
