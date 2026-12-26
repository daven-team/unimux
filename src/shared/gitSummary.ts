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
      return [
        summary.files === null
          ? tr('Pobrane commity: {commits}', { commits: summary.commits })
          : tr('Pobrane commity: {commits}, zmienione pliki: {files}', { commits: summary.commits, files: summary.files }),
        ...(summary.merged ? [tr('Nowy commit łączy je z Twoimi.')] : []),
      ].join('\n');
    case 'fetched':
      if (summary.behind) return tr('Nowe commity: {count}.', { count: summary.behind });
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

/** What git says about its way, not about what went wrong: addresses, updated refs, the start of a clone. */
const ASIDE = /^(?:(?:From|To) \S+$|Cloning into |\W{0,2}(?:[0-9a-f]{4,64}\.{2,3}[0-9a-f]{4,64}|\[[^\]]+\])\s+\S+\s+-> )/;
/** A line that names the reason (text.rs keeps the same one in a long error). "! [rejected] main -> main (fetch first)" is one. */
const REASON = /^(?:! \[|(?:remote: *)?(?:error|fatal):)/i;

/** The lines of a git error that say what is wrong (all of them when nothing is left). */
export function gitErrorText(error: string): string {
  const lines = error.split('\n').map((line) => line.trim()).filter(Boolean);
  const kept = lines.filter((line) => line.startsWith('!') || !ASIDE.test(line));
  return (kept.length ? kept : lines).join('\n');
}

export const GIT_ERROR_LINES = 4;
export const GIT_ERROR_CHARS = 280;

/**
 * A git error for a toast: the first line that names the reason (git lists the files after it) and the last lines, "…"
 * where lines are missing between them, no warnings; `cut`: there is more to read.
 */
export function shortGitError(error: string): { text: string; cut: boolean } {
  const all = gitErrorText(error).split('\n');
  const loud = all.filter((line) => !/^warning:/i.test(line));
  const lines = loud.length ? loud : all;
  const reason = lines.findIndex((line) => REASON.test(line));
  /** The last `count` lines, after the reason when it comes before them. */
  const pick = (count: number): string[] => {
    const from = lines.length - count;
    if (reason < 0 || reason >= from) return lines.slice(from);
    return [lines[reason] + (from > reason + 1 ? ' …' : ''), ...lines.slice(from)];
  };
  let count = Math.min(GIT_ERROR_LINES, lines.length);
  let shown = pick(count);
  while (shown.length > 1 && (shown.length > GIT_ERROR_LINES || shown.join('\n').length > GIT_ERROR_CHARS)) shown = pick(--count);
  const text = shown.join('\n');
  const long = text.length > GIT_ERROR_CHARS;
  return { text: long ? `${text.slice(0, GIT_ERROR_CHARS - 1).trimEnd()}…` : text, cut: long || shown.length < all.length };
}
