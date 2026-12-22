/** What the list and the editor both do with an agent file: copies for Claude Code, and removing it. */
import { parseAgentRef, type AgentEntry, type AgentScope, type CatalogErrorCode, type CatalogResult } from '../../../shared/catalog';
import type { MessageKey } from '../../../shared/i18n';
import { tr } from '../i18n';
import { toast } from '../store';
import type { ConfirmOptions } from '../ui/ConfirmDialog';
import type { MenuItem } from '../ui/types';
import type { AgentFormScope } from './agentForm';
import { ERRORS } from './problemText';

/** Where the file of an agent is and who reads it. */
export const KEPT_IN: Record<AgentFormScope, MessageKey> = {
  unimux: 'Zapisany w unimux', project: 'Zapisany w projekcie, czytany przez Claude Code', user: 'Zapisany dla mnie, czytany przez Claude Code',
};

type Confirm = (options: ConfirmOptions) => Promise<boolean>;
type CopyScope = 'user' | 'project';

const COPY: Record<CopyScope, { label: MessageKey; note: MessageKey }> = {
  project: { label: 'Zapisz w projekcie', note: 'Claude Code będzie wczytywać tego agenta we wszystkich sesjach w tym projekcie.' },
  user: { label: 'Zapisz dla mnie', note: 'Claude Code będzie wczytywać tego agenta we wszystkich Twoich sesjach.' },
};

/** Runs a catalog request; one the app did not answer counts as a failed one. */
export async function request<T>(call: () => Promise<CatalogResult<T>>): Promise<CatalogResult<T>> {
  try {
    return await call();
  } catch {
    return { ok: false, code: 'io' };
  }
}

const say = (code: CatalogErrorCode): void => toast(tr(ERRORS[code]), 'error');

/** Copies an agent to where Claude Code reads it too, once the user agreed; `null` when there is no copy. */
export async function copyAgent(agentRef: string, scope: CopyScope, projectId: string, confirm: Confirm): Promise<AgentEntry | null> {
  const name = parseAgentRef(agentRef)?.name;
  const { label, note } = COPY[scope];
  if (!name || !await confirm({ title: tr(label), message: tr(note), confirmLabel: tr(label) })) return null;
  const result = await request(() => window.mc.catalog.duplicate(agentRef, name, scope, scope === 'project' ? projectId : undefined));
  if (!result.ok) {
    say(result.code);
    return null;
  }
  toast(tr('Zapisano: {path}', { path: result.entry.path ?? name }));
  return result.entry;
}

/** Deletes the file of an agent, once the user agreed; whether it is gone. */
export async function removeAgent(agentRef: string, confirm: Confirm): Promise<boolean> {
  const read = await request(() => window.mc.catalog.read(agentRef));
  if (!read.ok) {
    say(read.code);
    return false;
  }
  const { path, hash } = read.entry;
  const name = parseAgentRef(agentRef)?.name ?? agentRef;
  const isWanted = await confirm({
    title: tr('Usunąć agenta {name}?', { name }),
    message: tr('Plik {path} zostanie usunięty.', { path: path ?? name }),
    confirmLabel: tr('Usuń'),
    tone: 'danger',
  });
  if (!isWanted) return false;
  const result = await request(() => window.mc.catalog.remove(agentRef, hash));
  if (!result.ok) say(result.code);
  return result.ok;
}

export interface AgentMenuActions {
  /** Left out in the editor itself. */
  open?: () => void;
  /** Left out where the agent cannot run in a cell. */
  startInCell?: () => void;
  duplicate: () => void;
  copyTo: (scope: CopyScope) => void;
  remove: () => void;
}

/** The menu of an agent; of a built-in one or one with a broken file there is less to do. */
export function agentMenu({ scope, broken }: { scope: AgentScope; broken: boolean }, act: AgentMenuActions): MenuItem[] {
  const isOwn = scope !== 'builtin';
  const canEdit = isOwn && !broken;
  const copyItem = (to: CopyScope): MenuItem[] => (scope === to ? [] : [{ id: to, label: tr(COPY[to].label), testId: `agent-menu-save-${to}`, onSelect: () => act.copyTo(to) }]);
  return [
    ...(act.open ? [{ id: 'open', label: canEdit ? tr('Edytuj') : tr('Szczegóły'), icon: canEdit ? 'edit' : 'info', testId: 'agent-menu-open', onSelect: act.open } satisfies MenuItem] : []),
    ...(act.startInCell && !broken ? [{ id: 'cell', label: tr('Uruchom w komórce'), icon: 'terminal', testId: 'agent-menu-cell', onSelect: act.startInCell } satisfies MenuItem] : []),
    ...(broken ? [] : [{ id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', testId: 'agent-menu-duplicate', onSelect: act.duplicate } satisfies MenuItem]),
    ...(canEdit ? [
      { separator: true } satisfies MenuItem,
      ...copyItem('project'),
      ...copyItem('user'),
      { separator: true } satisfies MenuItem,
      { id: 'remove', label: tr('Usuń'), icon: 'trash', danger: true, testId: 'agent-menu-remove', onSelect: act.remove } satisfies MenuItem,
    ] : []),
  ];
}
