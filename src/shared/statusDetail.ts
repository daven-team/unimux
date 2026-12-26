// What a cell says about itself, everywhere it shows: its state in the one language of states (stateMarks.ts), and the sentence
// behind it for a tooltip ("praca: polecenie", "kod wyjścia 1"). The tracker (status.ts) keeps the detail this is made of.
import { errorPhrase } from './alerts';
import type { MessageKey, MessageParams } from './i18n';
import { markOf, toolText, wordOf, type AppState, type MarkKind } from './stateMarks';
import type { SshPhase } from './ssh';
import type { CellStatus, StatusDetail } from './status';
import { LIMIT_CODES, saysLess, waitKindOf, waitState, type WaitMark } from './waiting';

export type { StatusDetail, StatusDetailKind } from './status';

/** A message key (Polish) and its parameters. */
export interface StatusText {
  key: MessageKey;
  params?: MessageParams;
}

/** Flat, so that a cell draws again only when one of these changes. */
export interface CellSays {
  state: AppState;
  /** The tool that asks for a permission. */
  tool?: string;
  /** Its agent or its process ended: it can only be started again. */
  isEnded: boolean;
  /** Only the mark: a command of a shell that failed and was read is no news. */
  isMarkOnly: boolean;
}

/** The mark of a cell; a ring for a process that ended. */
export type CellMarkKind = MarkKind | 'exited';

const says = (state: AppState, more: Partial<CellSays> = {}): CellSays => ({ state, isEnded: false, isMarkOnly: false, ...more });

/** What is known of a cell in the store. */
export interface CellFacts {
  detail?: StatusDetail;
  /** The code of a turn that ended with an error. */
  failure?: string;
  /**
   * What it waits for, as the lists and the tabs have it (`ui.waits`). Once the user has looked at the cell a finished turn says
   * nothing any more, while a question, a failed turn and a limit stay until something follows.
   */
  mark?: WaitMark;
  /** Its CLI ended, whatever ran in the shell that came back since. */
  hasEnded?: boolean;
}

export function cellSays(status: CellStatus, { detail, failure, mark, hasEnded = false }: CellFacts = {}): CellSays {
  const hasBadCode = (detail?.kind === 'exit-code' || detail?.kind === 'cli-exited') && !!detail.code;
  if (status === 'working') return says('working');
  if (hasEnded || status === 'exited' || detail?.kind === 'cli-exited' || failure === 'cli-exited') return says(hasBadCode || failure !== undefined ? 'failed' : 'rest', { isEnded: true });
  if (status === 'idle') return hasBadCode ? says('failed', { isMarkOnly: true }) : says('rest');
  // The mark comes a moment after its status: until then nothing is said to be unread.
  const isRead = !mark || mark.seenAt !== undefined;
  const known = waitKindOf(status, detail, failure);
  const wait = saysLess(known, mark, !detail && failure === undefined) ? mark : known;
  if (!wait || (wait.kind === 'done' && isRead)) return says('rest');
  if (wait.kind === 'failed') return says('failed', { isMarkOnly: isRead });
  return says(waitState(wait.kind), wait.tool === undefined ? {} : { tool: wait.tool });
}

/** An SSH cell until its shell is open; null then: its terminal says the rest. Its card has the words of a closed session. */
export function sshSays(phase: SshPhase | undefined, asks: boolean, isCancelled: boolean): CellSays | null {
  if (asks) return says('question');
  if (phase === 'connected') return null;
  if (phase === 'connecting' || phase === 'verifying' || phase === 'authenticating') return says('working');
  return says(phase === 'error' && !isCancelled ? 'failed' : 'rest');
}

export const cellMark = ({ state, isEnded }: CellSays): CellMarkKind | null => markOf(state, 'cell') ?? (isEnded ? 'exited' : null);

/** Whether the word of its state stands beside the name: not where the mark says it all, and work shows its time instead. */
export const hasCellWord = ({ state, isEnded, isMarkOnly }: CellSays): boolean => !isEnded && !isMarkOnly && state !== 'working' && wordOf(state) !== null;

/** The sentence behind the state: what the agent does right now, or how it ended. Null when the word says it all. */
export function cellDetail(status: CellStatus, detail: StatusDetail | undefined, failure: string | undefined): StatusText | null {
  if (detail?.kind === 'cli-exited') return detail.code ? { key: 'CLI zakończył działanie (kod {code})', params: { code: detail.code } } : { key: 'CLI zakończył działanie' };
  if (status === 'exited') return detail?.code ? { key: 'kod wyjścia {code}', params: { code: detail.code } } : { key: 'zakończony' };
  if (status === 'waiting' && failure !== undefined) return LIMIT_CODES.has(failure) ? null : { key: errorPhrase(failure) };
  if (status !== 'working') return detail?.kind === 'exit-code' && detail.code ? { key: 'kod wyjścia {code}', params: { code: detail.code } } : null;
  switch (detail?.kind) {
    case 'tool': {
      const tool = detail.tool ? toolText(detail.tool) : null;
      return tool && { key: 'praca: {tool}', params: { tool } };
    }
    case 'subagent': return detail.tool ? { key: 'subagent: {name}', params: { name: detail.tool } } : { key: 'subagent pracuje' };
    case 'compact': return { key: 'kompaktuje kontekst' };
    case 'background': return { key: 'zadania w tle' };
    case 'command': return { key: 'polecenie działa' };
    default: return null;
  }
}
