import { useMemo } from 'react';
import { LONG_WORD, wordParts } from './longWords';

/** A text as it was written; a word of hundreds of letters in it cannot hold up the window. */
export function Words({ text }: { text: string }) {
  const parts = useMemo(() => wordParts(text), [text]);
  return parts.map((part, i) => (part.isLong ? <span key={i} className={LONG_WORD}>{part.text}</span> : part.text));
}
