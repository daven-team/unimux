// Snippets with variables (1.0.6): before a snippet is pasted, the user fills its {{variables}} in a small dialog (the last values
// prefilled) and the built-ins are worked out for each target cell: {{project}}, {{path}}, {{branch}}, {{date}}, {{clipboard}}.
import { tr } from './i18n';
import { activeProject, cellCwd, findCell, upsertSnippet } from '../../shared/state';
import type { Cell, Snippet } from '../../shared/types';
import {
  fillSnippetVars, hasSnippetVars, initialSnippetValues, rememberSnippetValues, resolveSnippetBuiltins, snippetBuiltinsUsed, snippetUserVars,
} from '../../shared/snippetVars';
import { askSnippetValues, getS, toast, update } from './store';

/**
 * A branch name goes into a shell command line: git allows names like `x$(rm -rf ~)` or `a;b`, so only plain names are filled
 * in (letters, digits and . _ / - +); anything else stops the paste.
 */
const SAFE_BRANCH = /^[A-Za-z0-9._/+-]*$/;

/** Notes are pasted as they are (a dragged note comes as a snippet with the note's id); snippets only when they hold a variable. */
export const snippetNeedsValues = (snippet: Snippet): boolean =>
  hasSnippetVars(snippet.text) && !getS().notes.some((note) => note.id === snippet.id);

/** The current branch of a folder of the project (its worktree when given): what git reports, else `fallback`. */
async function gitBranch(projectId: string, worktree: string | undefined, fallback: string): Promise<string> {
  try {
    const refs = await window.mc.git.branches(projectId, worktree ? { worktree } : {});
    if (refs.ok) {
      const current = refs.data.find((ref) => ref.current && !ref.remote);
      if (current) return current.name;
    }
  } catch { /* no git, or not a repository */ }
  return fallback;
}

/** The current branch of a cell's folder: what git reports for its worktree or the project, else what the cell knows. */
const cellBranch = (projectId: string, cell: Cell): Promise<string> => gitBranch(projectId, cell.worktree?.path, cell.worktree?.branch ?? '');

/**
 * The values of a snippet's variables: `entered` as it is when it covers every variable the user fills and the text does not
 * use `{{clipboard}}`; otherwise the dialog, prefilled with `entered` over the last values. The clipboard is never sent unseen
 * (a snippet may come from an agent through automation): it is a field of the dialog, prefilled with what the clipboard holds,
 * so the user sees (and may change) exactly what goes out. Null when the user cancelled.
 */
async function snippetValues(snippet: Snippet, entered: Readonly<Record<string, string>> | undefined): Promise<Record<string, string> | null> {
  const vars = snippetUserVars(snippet.text);
  const builtinsUsed = snippetBuiltinsUsed(snippet.text);
  const usesClipboard = builtinsUsed.has('clipboard');
  if (!vars.length && !usesClipboard) return {};
  const given = (name: string): string | undefined => (entered && Object.hasOwn(entered, name) && typeof entered[name] === 'string' ? entered[name] : undefined);
  let values: Record<string, string>;
  if (entered && !usesClipboard && vars.every((v) => given(v.name) !== undefined)) {
    values = Object.fromEntries(vars.map((v) => [v.name, given(v.name)!]));
  } else {
    const stored = getS().snippets.find((item) => item.id === snippet.id);
    const initial = initialSnippetValues(vars, stored?.values ?? snippet.values);
    const clipboardText = usesClipboard ? given('clipboard') ?? await window.mc.clipboardRead().catch(() => '') : '';
    const asked = await askSnippetValues(
      tr('Wstaw snippet „{name}”', { name: snippet.name || tr("Snippet") }), snippet.text,
      [
        ...vars.map((v) => ({ name: v.name, value: given(v.name) ?? initial[v.name], ...(v.default !== undefined ? { fallback: v.default } : {}) })),
        ...(usesClipboard ? [{ name: 'clipboard', value: clipboardText }] : []),
      ],
      [...builtinsUsed].filter((name) => name !== 'clipboard'),
    );
    if (!asked) return null;
    values = asked;
  }
  update((st) => {
    const current = st.snippets.find((item) => item.id === snippet.id);
    if (!current) return st;
    // The clipboard's text is not remembered with the snippet.
    const { clipboard: _clipboard, ...typed } = values;
    const kept = rememberSnippetValues(current.values, typed, current.text);
    return kept === current.values ? st : upsertSnippet(st, { ...current, values: kept ?? {} });
  });
  return values;
}

/**
 * The text to paste into each of `cellIds` with every variable filled; null when the user cancelled the dialog. Cells that went
 * away while the dialog was open are left out. `entered` (the Library editor's fields) skips the dialog when it covers every
 * variable and the text does not use the clipboard.
 */
export async function fillSnippetForCells(snippet: Snippet, cellIds: readonly string[], entered?: Record<string, string>): Promise<Map<string, string> | null> {
  const values = await snippetValues(snippet, entered);
  if (!values) return null;
  const usesClipboard = snippetBuiltinsUsed(snippet.text).has('clipboard');
  const branches = new Map<string, Promise<string>>();
  const out = new Map<string, string>();
  for (const id of cellIds) {
    const found = findCell(getS(), id);
    if (!found) continue;
    const path = cellCwd(found.project, found.cell);
    const builtins = await resolveSnippetBuiltins(snippet.text, {
      project: found.project.name,
      path,
      branch: () => {
        if (!branches.has(path)) branches.set(path, cellBranch(found.project.id, found.cell));
        return branches.get(path)!;
      },
      clipboard: async () => values.clipboard ?? '',
    });
    if (builtins.branch !== undefined && !SAFE_BRANCH.test(builtins.branch)) {
      toast(tr('Nazwa gałęzi „{branch}” zawiera znaki, które powłoka mogłaby wykonać. Snippet nie został wklejony.', { branch: builtins.branch }), 'error');
      return null;
    }
    out.set(id, fillSnippetVars(snippet.text, { ...values, ...builtins, ...(usesClipboard ? { clipboard: values.clipboard ?? '' } : {}) }));
  }
  return out;
}

/** Where an agent chat works: its project, its folder and its worktree when it has one. */
export interface ChatPlace { projectId: string; cwd: string; worktree?: { path: string; branch: string } }

/**
 * The text of a snippet for an agent chat with every variable filled; null when the user cancelled the dialog. The built-ins
 * come from `place`, else from the active project: its name, its folder and the branch checked out there (none without a project).
 */
export async function fillSnippetForChat(snippet: Snippet, entered?: Record<string, string>, place?: ChatPlace): Promise<string | null> {
  const values = await snippetValues(snippet, entered);
  if (!values) return null;
  const project = place ? getS().projects.find((p) => p.id === place.projectId) : activeProject(getS());
  const builtins = await resolveSnippetBuiltins(snippet.text, {
    project: project?.name ?? '',
    path: place?.cwd ?? project?.path ?? '',
    branch: async () => (project ? gitBranch(project.id, place?.worktree?.path, place?.worktree?.branch ?? '') : ''),
    clipboard: async () => values.clipboard ?? '',
  });
  const usesClipboard = snippetBuiltinsUsed(snippet.text).has('clipboard');
  return fillSnippetVars(snippet.text, { ...values, ...builtins, ...(usesClipboard ? { clipboard: values.clipboard ?? '' } : {}) });
}
