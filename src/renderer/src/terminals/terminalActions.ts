// What the palette, the keys and the cell menu do with the text of a terminal.
import { findCell, getProfile } from '../../../shared/state';
import { cellExportSource } from '../convExport';
import { tr } from '../i18n';
import { getS, toast } from '../store';
import { terminals } from './TerminalManager';

/** Copies the last answer of an agent, or what the last command of a shell printed. */
export async function copyLastOutput(cellId: string): Promise<void> {
  const cell = findCell(getS(), cellId)?.cell;
  if (!cell) return;
  const isAgent = !cell.ssh && getProfile(getS(), cell.profileId).cli !== 'shell';
  if (!isAgent) {
    const text = terminals.commands(cellId)?.lastOutput();
    if (text) copied(text);
    else toast(tr('Nie widać tu wyniku żadnego polecenia.'));
    return;
  }
  const source = cellExportSource(cellId);
  const data = source && await window.mc.conversations.exportData(source).catch(() => null);
  const answers = data?.ok && !data.capped ? data.items.flatMap((item) => (item.kind === 'msg' && item.role === 'assistant' && item.text.trim() ? [item.text] : [])) : [];
  if (answers.length) copied(answers[answers.length - 1]);
  else toast(data?.capped ? tr('Ta rozmowa jest za długa, żeby odczytać z niej ostatnią odpowiedź.') : tr('Ten agent nie ma jeszcze żadnej odpowiedzi.'));
}

function copied(text: string): void {
  window.mc.clipboardWrite(text);
  toast(tr('Skopiowano'));
}

/** Scrolls to the command before or after the one at the top of the view. */
export function jumpCommand(cellId: string, dir: -1 | 1): void {
  if (!terminals.commands(cellId)?.jump(dir)) toast(tr('Ten terminal nie zaznacza poleceń: skok działa w komórkach z powłoką.'));
}
