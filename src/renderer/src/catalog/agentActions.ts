/** What the list and the editor both do with an agent file: its menu, copies for Claude Code, and the move to the bin. */
import { parseAgentRef, type AgentEntry, type AgentScope, type CatalogErrorCode, type CatalogResult } from '../../../shared/catalog';
import type { MessageKey } from '../../../shared/i18n';
import { displayCombo, parseDefault } from '../../../shared/shortcuts';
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

export const say = (code: CatalogErrorCode): void => toast(tr(ERRORS[code]), 'error');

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
  toast(tr('Zapisano: {path}', { path: name }), 'info', result.entry.path ?? undefined);
  return result.entry;
}

/**
 * Moves something to the bin with `remove`. When the bin does not take it, the user decides whether it is deleted for good;
 * `null` when it stays.
 */
export async function moveToBin(path: string, confirm: Confirm, remove: (isForGood: boolean) => Promise<CatalogResult<{}>>): Promise<CatalogResult<{}> | null> {
  const result = await request(() => remove(false));
  if (result.ok || result.code !== 'noBin') return result;
  return await confirmForGood(path, confirm) ? request(() => remove(true)) : null;
}

/** The bin did not take the file: whether it is deleted for good. */
export const confirmForGood = (path: string, confirm: Confirm): Promise<boolean> => confirm({
  title: tr('Usunąć na stałe?'),
  message: tr('Nie udało się przenieść do kosza: {path}. Usuniętego na stałe nie da się odzyskać.', { path }),
  confirmLabel: tr('Usuń na stałe'),
  tone: 'danger',
  cautious: true,
});

/** The key that does it on the row of an agent. */
function deleteKey(): string | undefined {
  const { platform } = window.mc;
  const combo = parseDefault('Delete', platform);
  return combo ? displayCombo(combo, platform) : undefined;
}

export interface AgentMenuActions {
  /** Left out in the editor itself. */
  open?: () => void;
  /** Left out where the agent cannot run in a cell. */
  startInCell?: () => void;
  duplicate: () => void;
  /** Left out in the list: the settings of the agent offer it. */
  copyTo?: (scope: CopyScope) => void;
  remove: () => void;
}

/** The menu of an agent; of a built-in one or one with a broken file there is less to do. */
export function agentMenu({ scope, broken }: { scope: AgentScope; broken: boolean }, act: AgentMenuActions): MenuItem[] {
  const isOwn = scope !== 'builtin';
  const canEdit = isOwn && !broken;
  const copyItem = (to: CopyScope): MenuItem[] => (scope === to || !act.copyTo ? [] : [{ id: to, label: tr(COPY[to].label), testId: `agent-menu-save-${to}`, onSelect: () => act.copyTo?.(to) }]);
  return [
    ...(act.open ? [{ id: 'open', label: canEdit ? tr('Edytuj') : tr('Szczegóły'), icon: canEdit ? 'edit' : 'info', testId: 'agent-menu-open', onSelect: act.open } satisfies MenuItem] : []),
    ...(act.startInCell && !broken ? [{ id: 'cell', label: tr('Uruchom w terminalu'), icon: 'terminal', testId: 'agent-menu-cell', onSelect: act.startInCell } satisfies MenuItem] : []),
    ...(broken ? [] : [{ id: 'duplicate', label: tr('Duplikuj'), icon: 'duplicate', testId: 'agent-menu-duplicate', onSelect: act.duplicate } satisfies MenuItem]),
    ...(canEdit ? [
      ...(act.copyTo ? [{ separator: true } satisfies MenuItem, ...copyItem('project'), ...copyItem('user')] : []),
      { separator: true } satisfies MenuItem,
      { id: 'remove', label: tr('Usuń'), icon: 'trash', shortcut: act.open && deleteKey(), danger: true, testId: 'agent-menu-remove', onSelect: act.remove } satisfies MenuItem,
    ] : []),
  ];
}

/** The menu of an agent that is in no list any more; `hasChats`: some of its chats are not archived. */
export function goneMenu({ builtin, hasChats }: { builtin: boolean; hasChats: boolean }, act: { openSettings: () => void; remove: () => void; removeForGood: () => void }): MenuItem[] {
  return [
    // A built-in one is not lost: its provider is turned off.
    ...(builtin ? [{ id: 'settings', label: tr('Otwórz ustawienia dostawcy'), icon: 'settings', testId: 'agent-menu-settings', onSelect: act.openSettings } satisfies MenuItem] : []),
    { id: 'leave', label: tr('Usuń z listy'), icon: 'archive', shortcut: deleteKey(), disabled: !hasChats, testId: 'agent-menu-leave', onSelect: act.remove },
    ...(builtin ? [] : [{ id: 'remove', label: tr('Usuń agenta na stałe'), icon: 'trash', danger: true, testId: 'agent-menu-remove', onSelect: act.removeForGood } satisfies MenuItem]),
  ];
}
