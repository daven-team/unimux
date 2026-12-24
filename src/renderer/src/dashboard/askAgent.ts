// "Poproś agenta o zmianę": brings the owner of a card or page to the front with the user's request in its input, ready to be sent.
import type { Card, Page } from '../../../shared/dashboard';
import type { MessageKey } from '../../../shared/i18n';
import { openAgentDraft } from '../agent/threadStore';
import { tr } from '../i18n';
import { cellRefusesPaths } from '../pathDrop';
import { terminals } from '../terminals/TerminalManager';
import { toast } from '../ui/Toast';
import { showCellAnywhere } from '../waiting';
import { cellShownHere } from '../windowRole';

function pasteIntoCell(cellId: string, prompt: string): void {
  const ready = cellShownHere(cellId) && !cellRefusesPaths(cellId);
  // Showing the cell also leaves Agent mode.
  showCellAnywhere(cellId);
  if (!ready) {
    // A cell of a detached window, or one that does not run: a paste would be lost.
    window.mc.clipboardWrite(prompt);
    toast({ tone: 'warning', text: tr('Ta komórka nie może teraz przyjąć tekstu. Prośba jest w schowku: wklej ją, gdy agent będzie gotowy.') });
    return;
  }
  // Without bracketed paste every line break would press Enter.
  const text = terminals.bracketedPaste(cellId) ? prompt : prompt.replace(/\s*[\r\n]+\s*/g, ' ');
  terminals.paste(cellId, text, false, { focus: true });
}

export const isPage = (item: Card | Page): item is Page => 'content' in item;

type Refusals = Record<'ownerGone' | 'agentModeOff' | 'unknownCard', MessageKey>;
const CARD_REFUSALS: Refusals = {
  ownerGone: 'Agent, który dodał tę kartę, już nie istnieje. Możesz ją usunąć.',
  agentModeOff: 'Tę kartę dodał agent z trybu Agent, a ten tryb jest wyłączony. Włącz go, aby poprosić o zmianę.',
  unknownCard: 'Tej karty już nie ma na pulpicie.',
};
const PAGE_REFUSALS: Refusals = {
  ownerGone: 'Agent, który dodał tę stronę, już nie istnieje. Możesz ją usunąć.',
  agentModeOff: 'Tę stronę dodał agent z trybu Agent, a ten tryb jest wyłączony. Włącz go, aby poprosić o zmianę.',
  unknownCard: 'Tej strony już nie ma na pulpicie.',
};

/** Leaves the request with the agent that added the card or page; the user sends it there. Rejects when it could not be passed on. */
export async function askAgent(item: Card | Page, text: string): Promise<void> {
  const refusals = isPage(item) ? PAGE_REFUSALS : CARD_REFUSALS;
  const answer = await window.mc.dashboard.askAgent(item.id, text);
  if (!answer.ok) {
    if (answer.reason !== 'empty') toast({ tone: answer.reason === 'unknownCard' ? 'danger' : 'warning', text: tr(refusals[answer.reason]) });
    return;
  }
  const { target, prompt } = answer;
  if (target.kind === 'cell') pasteIntoCell(target.cellId, prompt);
  else {
    try {
      await openAgentDraft(target.kind === 'thread' ? { threadId: target.threadId } : { agentRef: target.agentRef, projectId: target.projectId }, prompt);
    } catch (e) {
      // The thread went after the answer.
      if (e instanceof Error && e.message === 'unknown thread') toast({ tone: 'warning', text: tr(refusals.ownerGone) });
      else throw e;
    }
  }
}
