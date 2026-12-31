/** Which rows the settings of an agent or of a group have, in their order. Says nothing of how they look. */
import type { ChatThread } from '../../../../shared/chat';
import type { MessageKey } from '../../../../shared/i18n';

/**
 * `own`: its file is the user's to change. `project`: its file comes with the project, so what it says is only read here. `plain`:
 * nothing is known beside its chats, as its file is broken or gone. `group`: the conversation of a group.
 */
export type PanelKind = 'own' | 'project' | 'builtin' | 'plain' | 'group';

export type RowId =
  | 'members' | 'addMember'
  | 'model' | 'permission' | 'accounts' | 'limit' | 'groupName' | 'parallel'
  | 'look' | 'instructions' | 'skills' | 'starters'
  | 'routines' | 'files' | 'voice' | 'bell' | 'results' | 'usage'
  | 'facts' | 'more';

export interface RowGroup {
  /** The one after the last heading has none. */
  label?: MessageKey;
  rows: readonly RowId[];
}

/** What this app and this provider can do at all. */
export interface PanelHas {
  /** The end of its usage limit is known, so a chat can go on by itself. */
  limit: boolean;
  /** There are groups of accounts for its provider. */
  accounts: boolean;
  voice: boolean;
  usage: boolean;
}

/** `thread`: the chat in front once it has begun. `hasFacts`: something of it is known. */
export function rowsOf(kind: PanelKind, thread: Pick<ChatThread, 'id'> | null, has: PanelHas, hasFacts = false): RowGroup[] {
  const isAgent = kind !== 'group' && kind !== 'plain';
  const pick = (rows: readonly (RowId | false)[]): RowId[] => rows.filter((row): row is RowId => row !== false);
  const groups: RowGroup[] = [
    { label: 'Agenci', rows: kind === 'group' ? ['members', 'addMember'] : [] },
    { label: 'Praca', rows: kind === 'group' ? ['groupName', 'parallel', 'bell'] : pick(['model', 'permission', isAgent && has.accounts && 'accounts', isAgent && has.limit && 'limit']) },
    // What an agent of a project is called and how it looks says the head already.
    { label: 'Kim jest i co umie', rows: kind === 'own' ? ['look', 'instructions', 'skills', 'starters'] : kind === 'project' ? ['instructions', 'skills', 'starters'] : [] },
    { label: 'Na co dzień', rows: isAgent ? pick(['routines', 'files', has.voice && 'voice', 'bell', 'results', has.usage && 'usage']) : [] },
    // Before the first message there is only the big editor behind the last row.
    { label: thread ? 'Ten czat' : undefined, rows: pick([thread !== null && hasFacts && 'facts', (thread !== null || kind === 'own' || kind === 'project') && 'more']) },
  ];
  return groups.filter(({ rows }) => rows.length > 0);
}
