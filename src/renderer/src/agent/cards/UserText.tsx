import { Fragment, useMemo } from 'react';
import { Words } from '../../ui/Words';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { isLongQuote, MAX_DEPTH, partsOf, plainQuote } from '../quotes';
import '../quotes.css';
import { useExpanded } from './entries';
import { LongText } from './LongText';

/** Three lines show; a longer text would only be laid out in vain. */
const FOLDED_CHARS = 1000;

/** What a quote says, with the quotes in it. */
function QuotedText({ text, depth = 1 }: { text: string; depth?: number }) {
  if (depth === MAX_DEPTH) return <LongText className="chat-quote__text" text={text} />;
  return partsOf(text).map((part, i) => (part.isQuote
    ? <blockquote key={i} className="chat-quote"><QuotedText text={part.text} depth={depth + 1} /></blockquote>
    : <LongText key={i} className="chat-quote__text" text={part.text} />));
}

function Quote({ id, text }: { id: string; text: string }) {
  const { tr } = useI18n();
  const [isOpen, toggle] = useExpanded(id);
  const isLong = isLongQuote(text);
  return (
    <blockquote className="chat-quote">
      {isLong && !isOpen ? <div className="chat-quote__text is-folded"><Words text={plainQuote(text).slice(0, FOLDED_CHARS)} /></div> : <QuotedText text={text} />}
      {isLong && (
        <Button className="chat-quote__more" variant="ghost" size="sm" inline iconRight={isOpen ? 'chevron-down' : 'chevron-right'} aria-expanded={isOpen} testId="chat-quote-more" onClick={toggle}>
          {tr(isOpen ? 'Zwiń' : 'Pokaż całość')}
        </Button>
      )}
    </blockquote>
  );
}

/** The text of a message of the user: its quotes as blocks, everything else as it was written. `id` names the message in the app. */
export function UserText({ id, text }: { id: string; text: string }) {
  const parts = useMemo(() => partsOf(text), [text]);
  return parts.map((part, i) => (
    <Fragment key={i}>{part.isQuote ? <Quote id={`quote:${id}/${i}`} text={part.text} /> : <LongText className="chat-user__text" text={part.text} />}</Fragment>
  ));
}
