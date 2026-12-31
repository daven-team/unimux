/** Jumps to a message or a step of a chat: reads older messages until it is there, opens its turn, and the list goes to it. */
import { create } from 'zustand';
import { tr } from '../../i18n';
import { toast } from '../../store';
import { foldedIn, type ThreadModel } from '../threadModel';
import { isTurnOpen, setTurnOpen } from '../turnFolds';
import { chatWire } from '../wire';

export interface Revealed {
  threadId: string;
  itemId: string;
  /** The chat has it now, and its turn is open. Until then the list only stands still, so that no older messages are dropped. */
  isThere: boolean;
}

/** The last jump of this window; another object for every one, also to the same place. */
const useReveal = create<{ last: Revealed | null }>(() => ({ last: null }));

export const useRevealed = (threadId: string): Revealed | null => useReveal(({ last }) => (last?.threadId === threadId ? last : null));

/** The turn whose steps have to be in the list for `itemId`; `null` for what stands there anyway. */
function turnToOpen(model: ThreadModel, itemId: string): string | null {
  const folded = foldedIn(model, itemId);
  if (folded) return folded;
  const entry = model.entries.get(itemId);
  // The steps of the turn that runs are behind the live line.
  return entry?.kind === 'item' && entry.item.kind !== 'agentMessage' && !model.entries.has(`turn:${entry.item.turnId}`) ? entry.item.turnId : null;
}

export async function revealItem(threadId: string, itemId: string): Promise<void> {
  const last = { threadId, itemId, isThere: false };
  useReveal.setState({ last });
  const wire = chatWire();
  const read = (): ThreadModel => wire.store(threadId).get();
  while (!read().order.includes(itemId) && read().hasOlder) {
    const { version } = read();
    await wire.loadOlder(threadId);
    // Another jump, or a page that could not be read.
    if (useReveal.getState().last !== last || read().version === version) break;
  }
  if (useReveal.getState().last !== last) return;
  if (!read().order.includes(itemId)) {
    useReveal.setState({ last: null });
    toast(tr('Tej wiadomości nie ma już w czacie.'), 'error');
    return;
  }
  const turnId = turnToOpen(read(), itemId);
  if (turnId && !isTurnOpen(turnId)) setTurnOpen(turnId, true);
  useReveal.setState({ last: { ...last, isThere: true } });
}
