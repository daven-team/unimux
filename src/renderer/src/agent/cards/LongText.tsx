/** A text of any length as it was written: the start of a very long one, and more of it when the user asks. */
import { useMemo, useState } from 'react';
import { Words } from '../../ui/Words';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';

/** A portion has at most so many lines and letters, but ends with a line. */
const LINES = 400;
const CHARS = 40_000;

/** The text cut at ends of lines; the line breaks between the portions are left out, as each one is a block of its own. */
export function portionsOf(text: string): string[] {
  const portions: string[] = [];
  let from = 0;
  let lines = 0;
  for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', end + 1)) {
    lines++;
    if (lines < LINES && end - from < CHARS) continue;
    portions.push(text.slice(from, end));
    from = end + 1;
    lines = 0;
  }
  // The last few lines are not worth a button.
  if (portions.length > 0 && lines < LINES / 10 && text.length - from < CHARS / 10) portions.push(`${portions.pop()}\n${text.slice(from)}`);
  else portions.push(text.slice(from));
  return portions;
}

export function LongText({ text, className }: { text: string; className: string }) {
  const { tr } = useI18n();
  const portions = useMemo(() => portionsOf(text), [text]);
  const [shown, setShown] = useState(1);
  return (
    <>
      {portions.slice(0, shown).map((portion, i) => <div key={i} className={className}><Words text={portion} /></div>)}
      {shown < portions.length && (
        <Button className="chat-more" variant="ghost" size="sm" inline icon="chevron-down" testId="chat-more" onClick={() => setShown(shown + 1)}>{tr('Pokaż więcej')}</Button>
      )}
    </>
  );
}
