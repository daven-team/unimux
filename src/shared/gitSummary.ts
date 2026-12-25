// What the user reads after a Git action: one short sentence made from the summary of the change, and git's own errors cut
// down to the lines that say what is wrong (the whole text stays one step away).
import type { GitOpResult } from './git';
import type { MessageKey, MessageParams } from './i18n';

type Tr = (key: MessageKey, params?: MessageParams) => string;

/** The sentence for a change that worked. `action` names it ("Pull") when nothing more is known. */
export function gitDoneText(tr: Tr, action: string, { summary }: GitOpResult): string {
  switch (summary?.kind) {
    case 'pulled':
      if (!summary.commits) return tr('Wszystko aktualne.');
      return summary.files === null
        ? tr('Pobrane commity: {commits}', { commits: summary.commits })
        : tr('Pobrane commity: {commits}, zmienione pliki: {files}', { commits: summary.commits, files: summary.files });
    case 'fetched':
      if (summary.behind) return tr('Nowe commity: {count}. Pobierzesz je przez Pull.', { count: summary.behind });
      if (!summary.updated) return tr('Nic nowego.');
      return summary.behind === 0 ? tr('Twoja gałąź jest aktualna. Nowości są tylko w innych gałęziach lub tagach.') : tr('Pobrano nowości ze zdalnego repozytorium.');
    case 'pushed':
      if (summary.commits) return tr('Wysłane commity: {count}, cel: {target}', { count: summary.commits, target: summary.target });
      return summary.commits === 0 && !summary.created ? tr('Wszystko jest już na {target}.', { target: summary.target }) : tr('Wysłano gałąź na {target}.', { target: summary.target });
    case 'committed': return tr('Commit {hash}: {subject}', { hash: summary.hash, subject: summary.subject });
    case 'switched': return tr('Bieżąca gałąź: {branch}', { branch: summary.branch });
    default: return tr('{action}: gotowe', { action });
  }
}

/** What git says about its way, not about what went wrong: addresses, updated refs, warnings, the start of a clone. */
const ASIDE = /^(?:(?:From|To) \S+$|Cloning into |warning:|\W{0,2}(?:[0-9a-f]{4,64}\.{2,3}[0-9a-f]{4,64}|\[[^\]]+\])\s+\S+\s+-> )/;

/** The lines of a git error that say what is wrong (all of them when nothing is left). */
export function gitErrorText(error: string): string {
  const lines = error.split('\n').map((line) => line.trim()).filter(Boolean);
  // "! [rejected] main -> main (fetch first)" is the reason itself.
  const kept = lines.filter((line) => line.startsWith('!') || !ASIDE.test(line));
  return (kept.length ? kept : lines).join('\n');
}

export const GIT_ERROR_LINES = 4;
export const GIT_ERROR_CHARS = 280;

/** A git error for a toast: its last lines that matter; `cut`: there is more to read. */
export function shortGitError(error: string): { text: string; cut: boolean } {
  const all = gitErrorText(error).split('\n');
  let from = Math.max(0, all.length - GIT_ERROR_LINES);
  while (from < all.length - 1 && all.slice(from).join('\n').length > GIT_ERROR_CHARS) from++;
  const text = all.slice(from).join('\n');
  const long = text.length > GIT_ERROR_CHARS;
  return { text: long ? `${text.slice(0, GIT_ERROR_CHARS - 1).trimEnd()}…` : text, cut: long || from > 0 };
}
