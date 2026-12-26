// The agents that started while the tool server did not run have no unimux tools until they start again. Once it runs
// (`McpInfo.startedWithoutTools`), the window that shows them says so in one toast that can restart them. It stays until the
// user closes it or every one of them ended or started again, and comes back only for an agent it did not name yet.
import type { McpInfo } from '../../shared/automation';
import { findCell } from '../../shared/state';
import { restartCell } from './actions';
import { tr } from './i18n';
import { getS } from './store';
import { terminals } from './terminals/TerminalManager';
import { dismissToast, toast, toastRows } from './ui/Toast';
import { cellShownHere } from './windowRole';

const named = new Set<string>();
/** The last toast; the user may have closed it. */
let last: { id: number; cells: string } | null = null;

const toollessHere = (info: McpInfo): string[] => (info.startedWithoutTools ?? []).filter((id) => findCell(getS(), id) && cellShownHere(id));

/** Restarts those of them that do not work right now, each on its conversation. */
async function restartIdle(): Promise<void> {
  // One may have started again since the toast came.
  const cells = toollessHere(await window.mc.getMcpInfo());
  for (const id of cells) {
    const cell = findCell(getS(), id)?.cell;
    if (cell && terminals.status(id) !== 'working') restartCell(id, cell.session ? 'resume' : 'new');
  }
}

/** Every `McpInfo` this window gets. */
export function tellOfToolless(info: McpInfo): void {
  const here = toollessHere(info);
  const cells = here.join('\n');
  const isNew = here.some((id) => !named.has(id));
  const open = last && toastRows().some((row) => row.id === last!.id) ? last : null;
  if (open ? cells === open.cells : !isNew) return;
  if (open) dismissToast(open.id);
  if (here.length === 0) return;
  here.forEach((id) => named.add(id));
  const text = tr('Narzędzia unimux już działają, ale agenci uruchomieni wcześniej jeszcze ich nie mają ({count}). Ponowne uruchomienie wznowi ich rozmowy i pominie tych, którzy teraz pracują.', { count: here.length });
  const id = toast({ tone: 'warning', text, sticky: true, action: { label: (t) => t('Uruchom ich ponownie'), onClick: () => void restartIdle() } });
  last = { id, cells };
}
