/**
 * What unimux itself writes to an agent: a notice about its inbox, the end of a wait, the answers of a group for its lead. The
 * agent needs the exact words; a person is told what they mean. Pure and free of the window.
 */

export type MachineNotice =
  | { what: 'task'; id: string; title: string; from: string }
  | { what: 'message'; id: string; from: string };

export interface MemberAnswer { name: string; branch?: string; text: string; isAnswer: boolean }

export type MachineText =
  /** Without items: several of them, or work unimux knows only by its words. */
  | { kind: 'inbox'; items: MachineNotice[]; body: string }
  | { kind: 'wait'; name: string; isOver: boolean; body: string }
  | { kind: 'answers'; members: MemberAnswer[] };

/** The words of "from" that name nobody. */
export const FROM_USER = 'the user';
export const FROM_LEAD = 'the lead';

const NOTICE = /new (?:task (\S+?)(?: "(.*?)")?|message (\S+)) from (.+?)(?=; new (?:task|message) |: read_inbox$|$)/gu;
const WAIT = /^unimux: wait "(.*)" (?:\([^()]*\) woke up|timed out after -?\d+ min)\.$/u;
/** A task and its text as the first words of a cell. */
const CELL_TASK = /^\[Unimux task (\S+?)\] (.*)$/u;
const CELL_WAITS = /^\[Unimux\] Your task (\S+) "(.*)" starts after tasks /u;
const CELL_TASKS = /^\[Unimux tasks\] You have \d+ open tasks/u;
const RESTARTED = 'unimux: this agent was restarted and the conversation resumed.';
/** Before each member (Rust `members_digest`); the header above it is in the language of the app. */
const MEMBER = /^### (.+)\n(`{3,})text\n/u;
const NO_ANSWER = '(no answer) ';

/** The text in the fence `lead` stands before; what the lead wrote comes in one. */
function unfenced(body: string): string {
  const inside = /^[^\n]*:\n(`{3,})text\n([\s\S]*)\n\1$/u.exec(body);
  return inside ? inside[2] : body;
}

function answersOf(text: string): MemberAnswer[] | null {
  const from = text.indexOf('\n\n### ');
  // The header is one short line.
  if (from <= 0 || text.slice(0, from).includes('\n')) return null;
  const members: MemberAnswer[] = [];
  let rest = text.slice(from + 2);
  while (rest) {
    const head = MEMBER.exec(rest);
    if (!head) return null;
    const inside = rest.slice(head[0].length);
    // The fence is longer than any in the text, so the first one ends it. The text may be empty.
    const end = `\n${inside}`.indexOf(`\n\n${head[2]}`) === 0 ? 0 : inside.indexOf(`\n${head[2]}`);
    if (end < 0) return null;
    const said = inside.slice(0, end).trim();
    const named = /^(.+) \(branch (.+)\)$/u.exec(head[1]);
    members.push({
      name: named?.[1] ?? head[1], ...(named && { branch: named[2] }),
      text: said.startsWith(NO_ANSWER) ? said.slice(NO_ANSWER.length) : said, isAnswer: !said.startsWith(NO_ANSWER),
    });
    rest = inside.slice(inside.indexOf(head[2], end) + head[2].length).replace(/^\n+/u, '');
  }
  return members;
}

/** What `text` says when unimux wrote it; `null` for the words of anybody else. */
export function machineTextOf(text: string): MachineText | null {
  const [line, ...more] = text.split('\n');
  const body = unfenced(more.join('\n').trim());
  if (line.startsWith('unimux: new task ') || line.startsWith('unimux: new message ')) {
    const items = [...line.matchAll(NOTICE)].map(([, task, title, message, from]): MachineNotice => (
      task !== undefined ? { what: 'task', id: task, title: title ?? '', from } : { what: 'message', id: message, from }));
    // Somebody may begin with the same words.
    return items.length > 0 && (body !== '' || line.endsWith(': read_inbox')) ? { kind: 'inbox', items, body } : null;
  }
  if (line === 'unimux: several new tasks and messages: read_inbox' || line === 'unimux: read_inbox' || line === RESTARTED || CELL_TASKS.test(line)) return { kind: 'inbox', items: [], body };
  const wait = WAIT.exec(line);
  if (wait) return { kind: 'wait', name: wait[1], isOver: line.includes('" timed out after '), body };
  const task = CELL_TASK.exec(line) ?? CELL_WAITS.exec(line);
  if (task) return { kind: 'inbox', items: [{ what: 'task', id: task[1], title: task[2], from: '' }], body };
  const members = answersOf(text);
  return members && { kind: 'answers', members };
}

/** A title made of such a text, which an earlier version cut off anywhere: what it named, `''` when nothing of that is left. */
export function machineTitle(title: string): { id: string; title: string } | null {
  const told = /^(?:unimux: (?:new (?:task|message)|wait|several new)\b|\[Unimux (?:task|tasks)?\b|\[Unimux\] )/u.exec(title);
  if (!told) return null;
  const id = /^(?:unimux: new task|\[Unimux task) ([\w-]+)/u.exec(title)?.[1] ?? '';
  const quoted = /"(.*?)(?:"|\.{3}$|$)/u.exec(title)?.[1] ?? /^\[Unimux task \S+\] (.+)$/u.exec(title)?.[1] ?? '';
  return { id, title: quoted.trim() };
}
