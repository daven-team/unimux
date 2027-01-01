/**
 * An agent uses a program of this computer (unimux-app src/control): what Settings know of it, and its steps in the words of the
 * user. A step comes at the start of what the tool answered (mcp_app/computer.rs), so it is there also when the rest was cut.
 * Agents of other makers name the calls in their own way, so their chats have no programs (unimux-mcp src/computer.rs).
 */
import type { ChatItem } from './chatEvents';
import { LABEL_CHARS, type StepLabel } from './labelTypes';
import { maskSecrets, shortText } from './secretMask';

/** Whether an agent could begin now: `windows` this is another system, `paused` the user paused the agents, `keys` other programs hold every key that would stop it. */
export type ControlStatus = 'ready' | 'windows' | 'paused' | 'keys';

export interface ControlStep {
  kind: 'programs' | 'opened' | 'looked' | 'pictured' | 'pressed' | 'typed' | 'scrolled' | 'waited' | 'done';
  program?: string;
  /** The name of what was pressed or written in. */
  element?: string;
  /** What a press came to; absent for a plain one. */
  does?: 'opens' | 'chooses' | 'unfolds' | 'folds';
  /** What was typed, without what looks like a key. */
  text?: string;
  /** The characters of the window that the agent read. */
  size?: number;
  /** It was sent, and nobody knows whether it happened. */
  isUnsure?: boolean;
}

/** One from the log of the control. */
export interface LoggedStep extends ControlStep {
  at: number;
}

export interface ControlApi {
  /** `null`: this version has no control. */
  status(): Promise<ControlStatus | null>;
  /** The steps of a control, by the id of its entry in the activity; empty when they are gone. */
  steps(id: string): Promise<LoggedStep[]>;
}

/** The activity of an agent that used a program. */
export const CONTROL_ACTION = 'control';

type ToolCall = Extract<ChatItem, { kind: 'toolCall' }>;

/** The text of `key` at the top of a JSON object that may be cut, as it stands there: what stands deeper is in the arguments, and may have any name. */
function topText(json: string, key: string): string | undefined {
  let depth = 0;
  for (const [all, first, , second] of json.matchAll(/"((?:[^"\\]|\\.)*)"(\s*:\s*"((?:[^"\\]|\\.)*)")?|[{}[\]]/g)) {
    if (first === undefined) depth += all === '{' || all === '[' ? 1 : -1;
    else if (depth === 1 && first === key && second !== undefined) return second;
  }
  return undefined;
}

/** Whether a step of a chat is a use of a program: only what unimux runs under this very name (unimux-mcp src/computer.rs, `test/fixtures/control-calls.json`). The arguments may be cut. */
export const isControl = (item: ToolCall): boolean => callsTool(item, 'computer');

/** The same for one tool of unimux, by its name. */
export function callsTool({ server, name, inputSummary }: ToolCall, tool: 'computer' | 'browser'): boolean {
  if (server !== 'unimux') return false;
  return name === tool || name === 'unimux_more' && topText(inputSummary, 'action') === 'call' && topText(inputSummary, 'name') === tool;
}

const STEP = /^\{"step":(\{(?:[^"{}]|"(?:[^"\\]|\\.)*")*\})/;
/** The answers of 1.3.0 test builds have it as it was typed. */
const masked = (value: unknown): unknown => (typeof value === 'string' ? maskSecrets(value) : value);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);

/** The step at the start of an answer, as it stands there; `null` when none does. */
export function stepRecord(item: ToolCall): Record<string, unknown> | null {
  try {
    return JSON.parse(STEP.exec(item.resultSummary ?? '')?.[1] ?? 'null') as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

/** What a use of a program did; `null` while it runs and when nothing came back. */
export function controlStepOf(item: ToolCall): ControlStep | null {
  if (item.isError || !isControl(item)) return null;
  const step = stepRecord(item) as ControlStep | null;
  return step && Object.hasOwn(WORDS, step.kind) ? { kind: step.kind, program: text(step.program), element: text(masked(step.element)), text: text(masked(step.text)), ...(typeof step.does === 'string' && Object.hasOwn(PRESSED, step.does) && { does: step.does }), ...(typeof step.size === 'number' && { size: step.size }), ...(step.isUnsure === true && { isUnsure: true }) } : null;
}

type Words = (step: { program: string; element: string; text: string }) => StepLabel;
const NAMELESS: Partial<Record<ControlStep['kind'], Words>> = {
  pressed: ({ program }) => ({ key: 'Kliknięto w programie „{program}”', params: { program } }),
  typed: ({ program }) => ({ key: 'Wpisano tekst w programie „{program}”', params: { program } }),
};
const UNSURE: Partial<Record<ControlStep['kind'], Words>> = {
  pressed: ({ program }) => ({ key: 'Kliknięto w programie „{program}”, nie wiadomo, czy zadziałało', params: { program } }),
  typed: ({ program }) => ({ key: 'Wysłano tekst do programu „{program}”, nie wiadomo, czy dotarł', params: { program } }),
};
/** One name stands on the line of a list that was chosen and on the one that was opened. */
const PRESSED: Record<NonNullable<ControlStep['does']>, Words> = {
  opens: ({ program, element }) => ({ key: 'Otwarto „{element}” w programie „{program}”', params: { program, element } }),
  chooses: ({ program, element }) => ({ key: 'Wybrano „{element}” w programie „{program}”', params: { program, element } }),
  unfolds: ({ program, element }) => ({ key: 'Rozwinięto „{element}” w programie „{program}”', params: { program, element } }),
  folds: ({ program, element }) => ({ key: 'Zwinięto „{element}” w programie „{program}”', params: { program, element } }),
};
const WORDS: Record<ControlStep['kind'], Words> = {
  programs: () => ({ key: 'Sprawdzono otwarte programy' }),
  opened: ({ program }) => ({ key: 'Otwarto program „{program}”', params: { program } }),
  looked: ({ program }) => ({ key: 'Odczytano okno programu „{program}”', params: { program } }),
  pictured: ({ program }) => ({ key: 'Zrobiono zdjęcie okna programu „{program}”', params: { program } }),
  pressed: ({ program, element }) => ({ key: 'Naciśnięto „{element}” w programie „{program}”', params: { program, element } }),
  typed: ({ program, text }) => ({ key: 'Wpisano „{text}” w programie „{program}”', params: { program, text } }),
  scrolled: ({ program }) => ({ key: 'Przewinięto okno programu „{program}”', params: { program } }),
  waited: ({ program }) => ({ key: 'Poczekano na program „{program}”', params: { program } }),
  done: () => ({ key: 'Zakończono używanie programów' }),
};

/** A step that is over, in one line. */
export function controlLabel(step: ControlStep): StepLabel {
  const [program, element, text] = [step.program, step.element, step.text].map((value) => shortText(value ?? '', LABEL_CHARS));
  if (!program && step.kind !== 'programs' && step.kind !== 'done') return { key: 'Użyto programu na tym komputerze' };
  if (step.isUnsure) return (UNSURE[step.kind] ?? (({ program: name }) => ({ key: 'Użyto programu „{program}”, nie wiadomo, czy zadziałało', params: { program: name } })))({ program, element, text });
  const isNameless = step.kind === 'typed' ? !text : !element;
  const words = (step.kind === 'pressed' && step.does && PRESSED[step.does]) || WORDS[step.kind];
  return ((isNameless && NAMELESS[step.kind]) || words)({ program, element, text });
}

/** What a step has to say besides its line: how much the agent read. The words of the window themselves stay in no chat (`hide` in unimux-chat src/typed.rs). */
export const controlDetail = ({ program = '', size }: ControlStep): StepLabel | null => (size === undefined ? null
  : { key: 'Agent przeczytał okno programu „{program}” (liczba znaków: {count}). Czat nie zapisuje jego treści.', params: { program: shortText(program, LABEL_CHARS), count: String(size) } });

/** The fields between the step and the screen: a browser has some (its tab, the address, the title). */
const SCREEN = /^(?:,"(?!screen")\w+":(?:"(?:[^"\\]|\\.)*"|\{(?:[^"{}]|"(?:[^"\\]|\\.)*")*\}|[^"{},]+))*,"screen":"/;

/** What the page showed: the rest of the answer, which may be cut anywhere. */
export function screenOf(item: ToolCall): string {
  const all = item.resultSummary ?? '';
  const rest = all.slice(STEP.exec(all)?.[0].length ?? 0);
  const start = SCREEN.exec(rest);
  if (!start) return '';
  // To the closing quote, or to the last whole sign.
  const found = /^(?:[^"\\]|\\(?:u[\da-fA-F]{4}|[^u]))*/.exec(rest.slice(start[0].length))?.[0] ?? '';
  try {
    // The first line tells the agent whose words these are.
    return (JSON.parse(`"${found}"`) as string).replace(/^[^\n]*\n/, '').trim();
  } catch {
    return '';
  }
}

/** The programs of a turn, each once. */
export function usedPrograms(items: readonly ChatItem[]): string[] {
  const used = items.flatMap((item) => {
    const step = item.kind === 'toolCall' ? controlStepOf(item) : null;
    return step?.program ? [shortText(step.program, LABEL_CHARS)] : [];
  });
  return [...new Set(used)];
}
