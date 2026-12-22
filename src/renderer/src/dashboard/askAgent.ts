// "Poproś agenta o zmianę": brings the owner of a card to the front with the user's request in its input, ready to be sent.
import type { Card } from '../../../shared/dashboard';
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

function sayOwnerGone(): void {
  toast({ tone: 'warning', text: tr('Agent, który dodał tę kartę, już nie istnieje. Możesz ją usunąć.') });
}

/** Leaves the request with the agent that added the card; the user sends it there. Rejects when it could not be passed on. */
export async function askAgent(card: Card, text: string): Promise<void> {
  const answer = await window.mc.dashboard.askAgent(card.id, text);
  if (!answer.ok) {
    if (answer.reason === 'ownerGone') sayOwnerGone();
    else if (answer.reason === 'agentModeOff') toast({ tone: 'warning', text: tr('Tę kartę dodał agent z trybu Agent, a ten tryb jest wyłączony. Włącz go, aby poprosić o zmianę.') });
    else if (answer.reason === 'unknownCard') toast({ tone: 'danger', text: tr('Tej karty już nie ma na pulpicie.') });
    return;
  }
  const { target, prompt } = answer;
  if (target.kind === 'cell') pasteIntoCell(target.cellId, prompt);
  else {
    try {
      await openAgentDraft(target.kind === 'thread' ? { threadId: target.threadId } : { agentRef: target.agentRef, projectId: target.projectId }, prompt);
    } catch (e) {
      // The thread went after the answer.
      if (e instanceof Error && e.message === 'unknown thread') sayOwnerGone();
      else throw e;
    }
  }
}
