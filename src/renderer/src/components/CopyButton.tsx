import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { Button, type ButtonProps } from '../ui';
import './CopyButton.css';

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

/** Says "Skopiowano" to a screen reader; stands beside the button. */
export function CopiedStatus({ isCopied }: { isCopied: boolean }) {
  const { tr } = useI18n();
  return <span className="sr-only" role="status">{isCopied && tr('Skopiowano')}</span>;
}

/** Copies `text` and says so itself for a moment, in place of a notice; as wide with the one word as with the other. `text` may copy on its own and answer whether it did. */
export function CopyButton({ text, children, icon, ...rest }: Omit<ButtonProps, 'onClick' | 'children'> & { text: string | (() => Promise<boolean>); children?: string }) {
  const { tr } = useI18n();
  const [isCopied, noteCopied] = useCopied();
  const copy = async (): Promise<void> => {
    if (typeof text === 'string') window.mc.clipboardWrite(text);
    else if (!await text()) return;
    noteCopied();
  };
  const words = [children ?? tr('Kopiuj'), tr('Skopiowano')];
  if (isCopied) words.reverse();
  return (
    <>
      <Button {...rest} icon={icon && isCopied ? 'check' : icon} onClick={() => void copy()}><span className="copy-button__words" data-other={words[1]}>{words[0]}</span></Button>
      <CopiedStatus isCopied={isCopied} />
    </>
  );
}
