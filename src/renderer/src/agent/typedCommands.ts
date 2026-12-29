/** The commands of unimux that the user may type into the field of a chat. Only the exact words count. */
export type TypedCommand = { kind: 'compact' } | { kind: 'new' } | { kind: 'aside'; question: string };

export function typedCommand(text: string): TypedCommand | null {
  const typed = text.trim();
  if (typed === '/compact') return { kind: 'compact' };
  if (typed === '/new' || typed === '/clear') return { kind: 'new' };
  const aside = /^\/btw(?:\s+([^]+))?$/.exec(typed);
  return aside && { kind: 'aside', question: aside[1] ?? '' };
}
