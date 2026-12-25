import { useLayoutEffect, useRef } from 'react';
import { useI18n } from '../i18n';
import { IconButton } from '../ui/IconButton';
import { partsOf, plainQuote } from './quotes';
import './quotes.css';

/** The first two lines of a quote; its title has all of it. */
export function ShortQuote({ text }: { text: string }) {
  const plain = plainQuote(text);
  return <blockquote className="chat-quote chat-quote--short" title={plain}>{plain}</blockquote>;
}

interface ComposerQuotesProps {
  /** Names the group for the field, whose description it is. */
  id: string;
  quotes: readonly string[];
  isLocked?: boolean;
  onRemove?: (index: number) => void;
}

/** The quotes of a message that is being written, above its field. */
export function ComposerQuotes({ id, quotes, isLocked = false, onRemove }: ComposerQuotesProps) {
  const { tr } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  // The one that was added last is in view.
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [quotes.length]);
  if (quotes.length === 0) return null;
  return (
    <div ref={box} id={id} className="chat-quotes" role="group" aria-label={tr('Cytat')} data-testid={onRemove && 'chat-composer-quotes'}>
      {quotes.map((text, i) => (
        <div key={i} className="chat-quotes__one">
          <ShortQuote text={text} />
          {onRemove && <IconButton icon="close" size="sm" label={tr('Usuń cytat')} disabled={isLocked} testId={`chat-quote-remove-${i}`} onClick={() => onRemove(i)} />}
        </div>
      ))}
    </div>
  );
}

/** A waiting message in one line: its quotes softer and shorter than the words. */
export function QueuedText({ text, files }: { text: string; files: readonly string[] }) {
  const parts = partsOf(text);
  const shown = [...parts.map((part) => (part.isQuote ? plainQuote(part.text) : part.text)), ...files].filter(Boolean);
  return (
    <div className="chat-queue__text" title={shown.join(parts.some(({ isQuote }) => isQuote) ? '\n' : ' · ')}>
      {parts.map((part, i) => (part.isQuote
        ? <blockquote key={i} className="chat-quote chat-quote--inline">{plainQuote(part.text)}</blockquote>
        : <span key={i}>{part.text}</span>))}
      {files.length > 0 && <span>{[...(text ? [''] : []), ...files].join(' · ')}</span>}
    </div>
  );
}
