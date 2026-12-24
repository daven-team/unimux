// Who added a card or a page, as the user knows them: a cell by its label, a conversation by its title, an agent by its name, with the
// provider whose mark the card shows. Conversations are read only while a card belongs to one or to an agent.
import { useEffect, useState } from 'react';
import { cellLabel } from '../../../shared/agentWork';
import type { ChatThread } from '../../../shared/chat';
import type { OwnerKind } from '../../../shared/dashboard';
import type { MessageKey } from '../../../shared/i18n';
import { cellShell, shownProfileName } from '../../../shared/profiles';
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { findCell, getProfile } from '../../../shared/state';
import type { AppState } from '../../../shared/types';
import { useAgentNames } from '../catalog/useAgentNames';

export interface CardOwner {
  label: string;
  /** Null when it is not known (a closed cell, an agent without a conversation) or there is none (a shell). */
  provider: ProviderId | null;
}

/** What tells the owner of a card or a page. */
type Owned = { ownerKind: OwnerKind; ownerId: string };
type OwnerThread = Pick<ChatThread, 'id' | 'title' | 'agentRef' | 'provider' | 'updatedAt'>;

const BUILTIN = 'builtin:';

export function cardOwner(
  card: Owned, s: AppState, sessionTitles: Readonly<Record<string, string>>, threads: readonly OwnerThread[],
  tr: (key: MessageKey) => string, nameOf: (agentRef: string) => string,
): CardOwner {
  const { ownerKind, ownerId } = card;
  if (ownerKind === 'cell') {
    const cell = findCell(s, ownerId)?.cell;
    if (!cell) return { label: tr('Zamknięta komórka'), provider: null };
    const profile = getProfile(s, cell.profileId);
    return {
      label: cellLabel(cell, sessionTitles, shownProfileName(profile, cellShell(cell, s.settings.shell), tr)),
      provider: profile.cli === 'shell' ? cell.session?.cli ?? null : profile.cli,
    };
  }
  if (ownerKind === 'thread') {
    const thread = threads.find((t) => t.id === ownerId);
    if (!thread) return { label: tr('Nieznana rozmowa'), provider: null };
    return { label: thread.title.trim() || providerDisplayName(thread.provider, s.settings), provider: thread.provider };
  }
  if (ownerId.startsWith(BUILTIN)) {
    const provider = ownerId.slice(BUILTIN.length);
    return { label: providerDisplayName(provider, s.settings), provider };
  }
  // `unimux:<name>`, `user:<name>` or `project:<projectId>:<name>`; its newest conversation tells the provider it runs on.
  const newest = threads.filter((t) => t.agentRef === ownerId).reduce<OwnerThread | null>((a, b) => (a && a.updatedAt >= b.updatedAt ? a : b), null);
  return { label: nameOf(ownerId), provider: newest?.provider ?? null };
}

/** The names of the agents that own something (`nameOf` of `cardOwner`). */
export const useOwnerNames = (cards: readonly Owned[]): ((agentRef: string) => string) =>
  useAgentNames(cards.filter((card) => card.ownerKind === 'agent').map((card) => card.ownerId));

const NONE: readonly ChatThread[] = [];

/** The conversations the names of the owners need, kept up to date; none are read when cells own everything. */
export function useOwnerThreads(cards: readonly Owned[]): readonly ChatThread[] {
  const needed = cards.some((card) => card.ownerKind !== 'cell' && !card.ownerId.startsWith(BUILTIN));
  const [threads, setThreads] = useState<readonly ChatThread[]>(NONE);
  useEffect(() => {
    if (!needed) return;
    let closed = false;
    /** What events told while the list was on its way: newer than the list. */
    const told = new Map<string, ChatThread | null>();
    const merge = (list: readonly ChatThread[]) => [
      ...list.filter((t) => !told.has(t.id)),
      ...[...told.values()].filter((t) => t !== null),
    ];
    const off = window.mc.on('chat:threads', ({ upserts, removed }) => {
      for (const t of upserts) told.set(t.id, t);
      for (const id of removed) told.set(id, null);
      setThreads(merge);
    });
    window.mc.chat.list({ includeArchived: true }).then((list) => { if (!closed) setThreads(merge(list)); }, () => undefined);
    return () => { closed = true; off(); };
  }, [needed]);
  return threads;
}
