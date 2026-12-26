/** A question of unimux itself in the chat: what the agent wants unimux to do, whole, in the words of the user's language. */
import { useMemo } from 'react';
import type { AppAsk } from '../../../../shared/chatEvents';
import type { MessageKey, MessageParams } from '../../../../shared/i18n';
import { DiffLines, useUnifiedDiff } from '../../components/DiffLines';
import { InputFields, LongText } from '../../components/InputFields';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { InputLines, linesOf } from './InputLines';

type Tr = (key: MessageKey, params?: MessageParams) => string;

/** A title with more characters than this would scroll in its place, so it is a sentence below another title. */
const TITLE_LENGTH = 180;

/** The value that ends the sentence after a colon: a command, a query, names. It has a place of its own. */
const LAST_VALUE = /: \{(\w+)\}$/;

/** What the agent wants (`usunąć notatkę {target}`), as a question. Keys that are one already stay as they are. */
function asQuestion(key: string, params: Record<string, string>, tr: Tr): string {
  const last = LAST_VALUE.exec(key)?.[1];
  const said = tr(key as MessageKey, last ? { ...params, [last]: '' } : params);
  if (!key.includes('{target}') || key.endsWith('?')) return said;
  const what = said.replace(/\s*:\s*$/, '');
  return tr('{question}?', { question: what.charAt(0).toLocaleUpperCase() + what.slice(1) });
}

/** The question in one line, without the value that the card shows below it. */
export const appQuestion = ({ titleKey, params }: AppAsk, tr: Tr): string => visibleText(asQuestion(titleKey, params, tr));

const isLong = (app: AppAsk, tr: Tr): boolean => appQuestion(app, tr).length > TITLE_LENGTH;

export const appTitle = (app: AppAsk, tr: Tr): string => (isLong(app, tr) ? tr('Agent prosi o zgodę') : appQuestion(app, tr));

/** A long value comes cut (` ... (+120)`): the one of the call that it is the start of is whole. */
function wholeOf(value: string, input: Record<string, unknown>): string {
  const start = /^([\s\S]*) \.\.\. \(\+\d+\)$/.exec(value)?.[1];
  const whole = start && Object.values(input).find((other) => typeof other === 'string' && other.trim().startsWith(start));
  return typeof whole === 'string' ? whole : value;
}

/** The value at the end of a question, whole; empty without one. */
function lastValue({ key, params }: AppAsk['lines'][number], input: Record<string, unknown>): string {
  const last = LAST_VALUE.exec(key)?.[1];
  return last && params[last] ? wholeOf(params[last], input) : '';
}

function Diff({ text }: { text: string }) {
  const { tr } = useI18n();
  // Nobody allows what they have not seen: every line is there.
  const { shown, width } = useUnifiedDiff(text, Infinity, true);
  return <div className="chat-diff chat-request__diff"><DiffLines lines={shown} width={width} label={tr('Zmiany w pliku')} /></div>;
}

export function AppQuestion({ app }: { app: AppAsk }) {
  const { tr } = useI18n();
  const { titleKey, params, lines, diff, prompt } = app;
  const input = useMemo(() => app.input ?? {}, [app]);
  const last = LAST_VALUE.exec(titleKey)?.[1];
  const value = lastValue({ key: titleKey, params }, input);
  const rest = useMemo(() => {
    const shown = new Set([value, prompt ?? '', ...lines.map((line) => lastValue(line, input))].map((text) => text.trim()));
    const isShown = (other: unknown): boolean => typeof other === 'string' && other !== '' && shown.has(other.trim());
    const fields = Object.entries(input).filter(([name, other]) => name !== 'action' && !isShown(other));
    // The one thing the call is about: the question has its name.
    return fields.length === 1 && /(Id|Ref)$/.test(fields[0][0]) ? [] : fields;
  }, [input, lines, prompt, value]);
  const short = useMemo(() => (rest.length > 0 ? linesOf(Object.fromEntries(rest)) : null), [rest]);
  return (
    <>
      {isLong(app, tr) && <div className="chat-request__text">{appQuestion(app, tr)}</div>}
      {lines.map((line, i) => <div key={i} className="chat-request__text">{visibleText(sentence(line, input, tr))}</div>)}
      {value && (last === 'command' ? <LongText className="chat-request__code" text={value} whole /> : <div className="chat-request__text">{visibleText(value)}</div>)}
      {diff && <Diff text={diff} />}
      {prompt && <LongText className="chat-request__code" text={prompt} whole />}
      {short ? <InputLines lines={short} /> : <InputFields fields={rest} whole />}
    </>
  );
}

/** One of several questions about the same act. */
function sentence({ key, params }: AppAsk['lines'][number], input: Record<string, unknown>, tr: Tr): string {
  const last = LAST_VALUE.exec(key)?.[1];
  const said = tr(key as MessageKey, last ? { ...params, [last]: lastValue({ key, params }, input) } : params);
  return said.charAt(0).toLocaleUpperCase() + said.slice(1);
}
