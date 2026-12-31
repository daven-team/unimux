// 1.3.1: answers Claude Code's question about the account of a session for the user who chose once that the open conversations go
// along (shared/sessionOwner.ts has the rules). It can only come after a message, so the screen of a Claude cell is looked at a
// few times after each one, and in every cell when the user makes the choice. Every key is pressed only after a look at the
// row it would answer; a key of the user meanwhile leaves the dialog to them.
import { ownerStep, keepsSessions } from '../../shared/sessionOwner';
import { findCell, getProfile } from '../../shared/state';
import { getS } from './store';
import { terminals } from './terminals/TerminalManager';

/** When the screen is looked at after a message: Claude Code asks before it sends anything. */
const LOOKS_MS = [400, 1200, 3000];
/** How long a key may take to show. */
const KEY_SHOWS_MS = 2000;
/** The two steps take five keys; a dialog that needs more is not the known one. */
const MAX_KEYS = 8;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const answering = new Set<string>();
const looking = new Map<string, number>();

export function isLocalClaude(cellId: string): boolean {
  const s = getS();
  const cell = findCell(s, cellId)?.cell;
  return !!cell && !cell.ssh && getProfile(s, cell.profileId).cli === 'claude';
}

/** Whether the question was on the screen and got its answer. */
export async function answerOwner(cellId: string): Promise<boolean> {
  if (answering.has(cellId)) return false;
  answering.add(cellId);
  try {
    const typed = terminals.typedAt(cellId);
    let has = false;
    for (let keys = 0; keys < MAX_KEYS; keys++) {
      if (!keepsSessions(getS().settings) || !terminals.has(cellId) || terminals.typedAt(cellId) !== typed) return false;
      const before = terminals.screen(cellId);
      const step = before && ownerStep(before);
      if (!step) return has;
      if (step === 'leave' || !terminals.pressKey(cellId, step)) return false;
      has = true;
      const shown = before.join('\n');
      const deadline = Date.now() + KEY_SHOWS_MS;
      do await sleep(60); while (terminals.screen(cellId)?.join('\n') === shown && Date.now() < deadline);
      // The same screen after a key: it did not take it, and a second one could go too far.
      if (terminals.screen(cellId)?.join('\n') === shown) return false;
      await sleep(60);
    }
    return false;
  } finally {
    answering.delete(cellId);
  }
}

/** A message went into the cell: looks for the question for a moment. */
export async function watchForOwner(cellId: string): Promise<void> {
  if (!keepsSessions(getS().settings) || !isLocalClaude(cellId)) return;
  const turn = (looking.get(cellId) ?? 0) + 1;
  looking.set(cellId, turn);
  let waited = 0;
  for (const at of LOOKS_MS) {
    await sleep(at - waited);
    waited = at;
    if (looking.get(cellId) !== turn) return;
    if (await answerOwner(cellId)) break;
  }
  if (looking.get(cellId) === turn) looking.delete(cellId);
}
