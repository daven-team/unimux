/** A question of unimux itself in the chat: what the agent wants unimux to do, whole, in the words of the user's language. */
import { useMemo } from 'react';
import type { AppAsk, AppAskFile, AppAskLine } from '../../../../shared/chatEvents';
import { parseUnifiedDiff } from '../../../../shared/git';
import type { MessageKey, MessageParams } from '../../../../shared/i18n';
import { toldHeading } from '../../../../shared/mcpApp';
import { formatBytes } from '../../../../shared/sftpView';
import { DiffLines, useUnifiedDiff } from '../../components/DiffLines';
import { InputFields } from '../../components/InputFields';
import { TeamAgents } from '../../components/TeamAgents';
import { visibleText } from '../../dashboard/scriptText';
import { useI18n } from '../../i18n';
import { CodeBox } from '../../ui/CodeBox';
import { InputLines, linesOf } from './InputLines';

type Tr = (key: MessageKey, params?: MessageParams) => string;
type Input = Record<string, unknown>;

/** A title with more characters than this would scroll in its place, so it is a sentence below another title. */
const TITLE_LENGTH = 180;

/** A command or a query ends its sentence after a colon and has a place of its own. Names stay in the sentence, which would end
 *  in the air without them. */
const COMMAND = /: \{command\}$/;

const capital = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** What the agent wants (`usunąć notatkę {target}`), as a question. Keys that are one already stay as they are. */
function asQuestion({ key, params }: AppAskLine, tr: Tr): string {
  const said = tr(key as MessageKey, COMMAND.test(key) ? { ...params, command: '' } : params);
  return !key.includes('{target}') || key.endsWith('?') ? said : tr('{question}?', { question: capital(said.replace(/\s*:\s*$/, '')) });
}

/** The question in one line, without the command that the card shows below it. */
export const appQuestion = ({ titleKey, params }: AppAsk, tr: Tr): string => visibleText(asQuestion({ key: titleKey, params }, tr));

const isLong = (app: AppAsk, tr: Tr): boolean => appQuestion(app, tr).length > TITLE_LENGTH;

export const appTitle = (app: AppAsk, tr: Tr): string => (isLong(app, tr) ? tr('Agent prosi o zgodę') : appQuestion(app, tr));

/** What was asked, once it is over: all of it, and a question no more. */
export const appOutcome = ({ titleKey, params, lines }: AppAsk, tr: Tr): string =>
  visibleText([{ key: titleKey, params }, ...lines].map((line) => capital(tr(line.key as MessageKey, line.params)).replace(/^¿/, '').replace(/\s*\?$/, '')).join('; '));

/** A long value comes cut (` ... (+120)`): the one of the call that it is the start of is whole. */
function wholeOf(value: string, input: Input): string {
  const start = /^([\s\S]*) \.\.\. \(\+\d+\)$/.exec(value)?.[1];
  const whole = start && Object.values(input).find((other) => typeof other === 'string' && other.trim().startsWith(start));
  return typeof whole === 'string' ? whole : value;
}

/** The command of a question, whole; empty without one. */
const commandOf = ({ key, params }: AppAskLine, input: Input): string => (COMMAND.test(key) && params.command ? wholeOf(params.command, input) : '');

/** The fields that name something. Only these may go when the question has the same words: a user name or an address that happens to
 *  be the same as a name in it says more. */
const NAMING = /^(name|label|title|displayName|branch|dir|paths?|worktreePath|url)$|(Id|Ref)$/;
/** The fields that are the text of the file whose change the diff shows. */
const FILE_TEXT = /^(body|instructions)$/;

/** The names in the value of a question: all of it, and the parts of `folder (branch -> remote)` and of a list. */
const namesIn = (value: string): string[] => [value, ...value.split(/\s*(?:[(),]|->)\s*/)].map((name) => name.trim()).filter(Boolean);

/** What the agent gave and the card has not shown yet. */
function restOf({ titleKey, params, lines, prompt, diff }: AppAsk, input: Input): [name: string, value: unknown][] {
  const all = [{ key: titleKey, params }, ...lines];
  const whole = new Set([prompt ?? '', ...all.map((line) => commandOf(line, input))].map((text) => text.trim()));
  const names = new Set(all.flatMap((line) => Object.values(line.params).flatMap(namesIn)));
  const inFile = new Set(diff ? parseUnifiedDiff(diff, Infinity).lines.filter((line) => line.kind !== 'del').map((line) => line.text.trim()) : []);
  const isShown = (name: string, value: unknown): boolean => {
    if (Array.isArray(value)) return value.length > 0 && value.every((item) => typeof item === 'string' && isShown(name, item));
    if (typeof value !== 'string' || value.trim() === '') return false;
    const text = value.trim();
    return whole.has(text) || NAMING.test(name) && names.has(text) || !!diff && FILE_TEXT.test(name) || inFile.has(`${name}: ${text}`);
  };
  const rest = Object.entries(input).filter(([name, value]) => name !== 'action' && !isShown(name, value));
  // The one thing the call is about: the question has its name.
  return rest.length === 1 && /(Id|Ref)$/.test(rest[0][0]) ? [] : rest;
}

function Diff({ text }: { text: string }) {
  const { tr } = useI18n();
  // Nobody allows what they have not seen: every line is there.
  const { shown, width } = useUnifiedDiff(text, Infinity, true);
  return <div className="chat-diff chat-request__diff"><DiffLines lines={shown} width={width} label={tr('Zmiany w pliku')} /></div>;
}

/** A file that would run. */
function File({ file: { path, text, bytes, truncated, binary } }: { file: AppAskFile }) {
  const { tr, language } = useI18n();
  const size = formatBytes(bytes, language);
  const name = visibleText(path);
  return (
    <div>
      <div className="chat-request__label">{name}</div>
      {binary && <div className="input-cut">{tr('Plik binarny, treść nie jest pokazana.')}</div>}
      {truncated && !binary && <div className="input-cut">{tr('Plik jest za duży, by pokazać go w całości (pokazano {shown} z {size}).', { shown: formatBytes(new TextEncoder().encode(text).length, language), size })}</div>}
      {!binary && <CodeBox className="chat-request__code" label={name}>{visibleText(text || tr('Pusty plik'))}</CodeBox>}
    </div>
  );
}

/** What the card reads out with its title: the rest of the question, what is said to it and what would be typed. */
export function describedIds(app: AppAsk, moreId: string, tr: Tr): string | undefined {
  const { lines, notes = [], input } = app;
  const parts = [...(isLong(app, tr) ? [`${moreId}-question`] : []), ...(lines.length > 0 ? [moreId] : []), ...notes.map((_, i) => `${moreId}-note${i}`), ...(input ? [`${moreId}-input`] : [])];
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/** `moreId`: the element with the other questions; the ids of the other parts begin with it ({@link describedIds}). */
export function AppQuestion({ app, moreId }: { app: AppAsk; moreId?: string }) {
  const { tr } = useI18n();
  const { titleKey, params, lines, notes = [], files = [], diff, prompt, agents, picture } = app;
  const input = useMemo(() => app.input ?? {}, [app]);
  const command = commandOf({ key: titleKey, params }, input);
  const rest = useMemo(() => restOf(app, input), [app, input]);
  // Beside a picture stands what would be typed into the program: a field of the call says nothing to the user.
  const named = useMemo(() => (picture ? rest.map(([name, value]) => [name === 'text' ? tr('Tekst do wpisania') : name, value] as const) : rest), [picture, rest, tr]);
  const short = useMemo(() => (rest.length > 0 ? linesOf(Object.fromEntries(rest)) : null), [rest]);
  return (
    <>
      {isLong(app, tr) && <div id={moreId && `${moreId}-question`} className="chat-request__text">{appQuestion(app, tr)}</div>}
      {command && <CodeBox className="chat-request__code" label={tr('Polecenie')}>{visibleText(command)}</CodeBox>}
      {lines.length > 0 && (
        <div id={moreId} role="alert">
          {lines.map((line, i) => <div key={i} className="chat-request__text">{visibleText(sentence(line, input, tr))}</div>)}
        </div>
      )}
      {notes.map((note, i) => <div key={i} id={moreId && `${moreId}-note${i}`} className="chat-request__text">{visibleText(tr(note.key as MessageKey, note.params))}</div>)}
      {diff && <Diff text={diff} />}
      {agents && <TeamAgents agents={agents} />}
      {prompt && (
        <div>
          <div className="chat-request__label">{tr(toldHeading(titleKey))}</div>
          <CodeBox className="chat-request__code" label={tr(toldHeading(titleKey))}>{visibleText(prompt)}</CodeBox>
        </div>
      )}
      {files.map((file) => <File key={file.path} file={file} />)}
      {rest.length > 0 && <div id={moreId && `${moreId}-input`}>{short ? <InputLines lines={short.map(([, value], i) => [named[i][0], value])} /> : <InputFields fields={named} />}</div>}
      {/* Last: it is the highest, and nothing in words may wait below it. */}
      {picture && <img className="chat-request__picture" src={`data:${picture.mimeType};base64,${picture.data}`} width={picture.width} height={picture.height} data-testid="request-picture" alt={visibleText(tr('Część okna programu „{program}” z zaznaczonym miejscem, którego dotyczy pytanie', { program: params.program ?? '' }))} draggable={false} />}
    </>
  );
}

/** One of several questions about the same act. */
const sentence = (line: AppAskLine, input: Input, tr: Tr): string =>
  capital(tr(line.key as MessageKey, COMMAND.test(line.key) ? { ...line.params, command: commandOf(line, input) } : line.params));
