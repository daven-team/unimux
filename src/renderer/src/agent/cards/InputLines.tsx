/** The arguments of a tool call that fit in a few lines, read at a glance. */
import { visibleText } from '../../dashboard/scriptText';

/** What a line holds at the most; an input with more, or with other names than these, is drawn whole in another way. */
const LINES = 6;
const LINE_LENGTH = 160;
const LINE_NAME = /^[\w.$-]{1,40}$/;

/** A value as a line shows it: a text in quotes where it would read as something else; `null` when it needs more than a line. */
function lineOf(value: unknown): string | null {
  if (typeof value !== 'string') return typeof value === 'object' && value !== null ? null : JSON.stringify(value);
  // A run of spaces could push its end to the next line, where it would read as a field of its own.
  if (value.length > LINE_LENGTH || /[^\S ]| {2}/.test(value)) return null;
  const isPlain = value !== '' && value === value.trim() && !/^(["'\d[{+-]|(true|false|null)$)/.test(value);
  return isPlain ? value : JSON.stringify(value);
}

/** The fields of a short flat input, one line each; `null` for any other. */
export function linesOf(input: unknown): [name: string, value: string][] | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const lines = Object.entries(input).map(([name, value]) => [name, lineOf(value)] as const);
  const isShort = lines.length <= LINES && lines.every(([name, value]) => LINE_NAME.test(name) && value !== null);
  return isShort ? (lines as [string, string][]) : null;
}

export function InputLines({ lines }: { lines: [name: string, value: string][] }) {
  return (
    <dl className="chat-request__lines">
      {lines.map(([name, value]) => <div key={name}><dt>{name}: </dt><dd>{visibleText(value)}</dd></div>)}
    </dl>
  );
}
