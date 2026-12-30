// The menus of the title bar's menu bar (components/MenuBar.tsx): the app itself (the logo), File, Edit and View. Every item runs an action that exists
// elsewhere (the shortcuts' runShortcut, the actions, the files module); this file only lists them. The Edit items act on what
// had the keyboard before the menu opened: the code editor (CodeMirror), a text field, or a terminal.
import { HOME_TOOLS } from '../../shared/rightPanel';
import { displayCombo, parseDefault } from '../../shared/shortcuts';
import { tr } from './i18n';
import { openSettings } from './settings/openSettings';
import { getS, setUi } from './store';
import type { MenuItem } from './ui/types';
import { runShortcut, shortcutText } from './shortcuts';
import { createProject } from './actions';
import { canSaveAs, isFileDirty, openExternalFile, saveFile, saveFileAs, useFileStore } from './files';
import { frontKey } from './workspaceStrip';
import { terminals } from './terminals/TerminalManager';
import { openTerminalFind } from './terminals/terminalFind';
import { askNewAgent, askNewChat } from './agent/wantedNewChat';
import { askUpdateLook } from './components/UpdateBadge';
import { canOpenTool, openTool } from './panelActions';
import { getAppMode } from './shell/appModeActions';
import { hasIsland, islandLabel, toggleIsland } from './shell/islandSwitch';
import { hasDock, toggleDock } from './shell/dockSwitch';
import { toggleTeam } from './shell/rightPanelStore';
import { RIGHT_TABS } from './shell/rightRegistry';
import { setUiZoom, stepUiZoom, uiZoom } from './uiZoom';

// ── what had the keyboard ───────────────────────────────────────────────────

/** The element that had the keyboard before a menu of the bar opened (the menu takes the focus while it is open). */
let remembered: HTMLElement | null = null;
export function rememberFocus(): void {
  const el = document.activeElement;
  if (el instanceof HTMLElement && !el.closest('.ui-menu, [data-menubar]')) remembered = el;
  else if (!(el instanceof HTMLElement) || el === document.body) remembered = null;
}

type TextField = HTMLInputElement | HTMLTextAreaElement;
const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'tel', 'password', 'number', '']);
export type EditTarget =
  | { kind: 'code'; el: HTMLElement; editor: HTMLElement }
  | { kind: 'field'; el: TextField }
  | { kind: 'editable'; el: HTMLElement }
  | { kind: 'terminal'; el: HTMLElement; cellId: string }
  | { kind: 'none' };

/** What an Edit command acts on, from the element that has (had) the keyboard. */
export function editTargetOf(el: Element | null): EditTarget {
  if (!(el instanceof HTMLElement) || !el.isConnected) return { kind: 'none' };
  if (el.closest('.xterm')) {
    const cellId = el.closest('[data-cell-id]')?.getAttribute('data-cell-id');
    return cellId && terminals.xterm(cellId) ? { kind: 'terminal', el, cellId } : { kind: 'none' };
  }
  const editor = el.closest<HTMLElement>('.cm-editor');
  if (editor) return { kind: 'code', el, editor };
  if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUTS.has(el.type))) return { kind: 'field', el };
  if (el.isContentEditable) return { kind: 'editable', el };
  return { kind: 'none' };
}

type EditCommand = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll' | 'find';

const writable = (t: EditTarget): boolean =>
  t.kind === 'field' ? !t.el.readOnly && !t.el.disabled : t.kind === 'code' ? t.editor.querySelector('[contenteditable="true"]') !== null : t.kind === 'editable';
const fieldSelection = (el: TextField): string => {
  try { return el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0); } catch { return ''; } // number fields have no selection
};
const pageSelection = (): string => window.getSelection()?.toString() ?? '';

/** Which Edit items make sense for this target (the others are greyed out). */
export function editEnabled(t: EditTarget, command: EditCommand): boolean {
  if (command === 'find') return true;
  switch (t.kind) {
    case 'terminal': return command === 'copy' ? !!terminals.xterm(t.cellId)?.hasSelection() : command === 'paste' || command === 'selectAll';
    case 'field': return command === 'copy' ? t.el.type !== 'password' : command === 'selectAll' ? true : writable(t) && (command !== 'cut' || t.el.type !== 'password');
    case 'code': case 'editable': return command === 'copy' || command === 'selectAll' || writable(t);
    default: return command === 'copy' && pageSelection() !== '';
  }
}

/** The keyboard back where it was, then `command` on it. */
export async function runEdit(t: EditTarget, command: EditCommand): Promise<void> {
  if (t.kind !== 'none') t.el.focus({ preventScroll: true });
  if (t.kind === 'terminal') {
    const term = terminals.xterm(t.cellId);
    if (command === 'copy' && term?.hasSelection()) window.mc.clipboardWrite(term.getSelection());
    else if (command === 'paste') { const text = await window.mc.clipboardRead(); if (text) terminals.paste(t.cellId, text, false); }
    else if (command === 'selectAll') term?.selectAll();
    else if (command === 'find') openTerminalFind(t.cellId);
    return;
  }
  if (t.kind === 'code') {
    // CodeMirror is loaded with the editor; these imports only pick up the loaded modules.
    const [{ EditorView }, commands] = await Promise.all([import('@codemirror/view'), import('@codemirror/commands')]);
    const view = EditorView.findFromDOM(t.editor);
    if (!view) return;
    view.focus();
    const selected = () => view.state.selection.ranges.filter((r) => !r.empty).map((r) => view.state.sliceDoc(r.from, r.to)).join(view.state.lineBreak);
    if (command === 'undo') commands.undo(view);
    else if (command === 'redo') commands.redo(view);
    else if (command === 'selectAll') commands.selectAll(view);
    else if (command === 'copy' || command === 'cut') {
      const text = selected();
      if (!text) return;
      window.mc.clipboardWrite(text);
      if (command === 'cut' && !view.state.readOnly) view.dispatch({ ...view.state.replaceSelection(''), userEvent: 'delete.cut', scrollIntoView: true });
    } else if (command === 'paste') {
      const text = await window.mc.clipboardRead();
      if (text && !view.state.readOnly) view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.paste', scrollIntoView: true });
    } else if (command === 'find') findWithKey(view.contentDOM);
    return;
  }
  if (t.kind === 'field' || t.kind === 'editable') {
    const selected = t.kind === 'field' ? fieldSelection(t.el) : pageSelection();
    // execCommand keeps the field's own undo history and fires the input events React listens to.
    if (command === 'undo' || command === 'redo') document.execCommand(command);
    else if (command === 'selectAll') { if (t.kind === 'field') t.el.select(); else document.execCommand('selectAll'); }
    else if (command === 'copy' || command === 'cut') {
      if (!selected) return;
      window.mc.clipboardWrite(selected);
      if (command === 'cut') document.execCommand('delete');
    } else if (command === 'paste') {
      const text = await window.mc.clipboardRead();
      if (text) document.execCommand('insertText', false, text);
    } else if (command === 'find') findWithKey(t.el);
    return;
  }
  if (command === 'copy') { const text = pageSelection(); if (text) window.mc.clipboardWrite(text); }
  else if (command === 'find') findWithKey(document.body);
}

/**
 * Find: the same key press the place would get (Ctrl+F / Cmd+F): the code editor and the file tab in front open their find
 * widgets. When nothing takes it, the palette searches everywhere.
 */
function findWithKey(target: HTMLElement): void {
  const mac = window.mc.platform === 'darwin';
  const event = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  if (!event.defaultPrevented) setUi({ palette: true });
}

// ── the menus ───────────────────────────────────────────────────────────────

export type MenuId = 'app' | 'file' | 'edit' | 'view';
export const MENU_IDS: readonly MenuId[] = ['app', 'file', 'edit', 'view'];
export const menuTitle = (id: MenuId): string => (id === 'app' ? 'unimux' : id === 'file' ? tr('Plik') : id === 'edit' ? tr('Edycja') : tr('Widok'));

const hint = (id: string): string | undefined => shortcutText(id) || undefined;
/** The fixed text-editing keys (not app shortcuts): Ctrl+Z on Windows, Cmd+Z on macOS. */
const editHint = (template: string): string | undefined => {
  const platform = window.mc.platform;
  const combo = parseDefault(template, platform);
  return combo ? displayCombo(combo, platform) : undefined;
};

/** The file tab in front of the strip, if one is. */
function frontDocument() {
  const key = frontKey();
  if (!key?.startsWith('file:')) return null;
  const id = key.slice(5);
  return useFileStore.getState().documents.find((d) => d.id === id) ?? null;
}

async function openFileFromDialog(): Promise<void> {
  const path = await window.mc.openFileDialog();
  if (path) await openExternalFile(path);
}

function appItems(): MenuItem[] {
  return [
    { id: 'news', label: tr('Co nowego'), onSelect: () => setUi({ modal: { kind: 'changelog' } }) },
    { id: 'check-updates', label: tr('Sprawdź aktualizacje'), onSelect: askUpdateLook },
    { id: 'settings', label: tr('Ustawienia'), onSelect: () => openSettings() },
    { separator: true },
    // Always the end, also when the close button leaves unimux in the background.
    { id: 'quit', label: tr('Zakończ unimux'), onSelect: () => window.mc.quitApp() },
  ];
}

function fileMenu(): MenuItem[] {
  const isAgentMode = getAppMode() === 'agent';
  const doc = frontDocument();
  const textTab = !!doc && canSaveAs(doc) && !doc.saving;
  return [
    ...(isAgentMode ? [{ id: 'new-chat', label: tr('Nowy czat'), onSelect: () => askNewChat() }, { id: 'new-agent', label: tr('Nowy agent'), disabled: getS().activeProjectId === null, onSelect: askNewAgent }, { separator: true as const }] : []),
    { id: 'new-file', label: tr('Nowy plik tekstowy'), shortcut: hint('file.new'), onSelect: () => runShortcut('file.new') },
    { id: 'open-file', label: tr('Otwórz plik') + '…', onSelect: () => void openFileFromDialog() },
    { id: 'new-project', label: tr('Nowy projekt') + '…', onSelect: () => void createProject() },
    // It groups the projects in the panel of CLI mode.
    ...(isAgentMode ? [] : [{ id: 'new-folder', label: tr('Nowy folder projektów'), shortcut: hint('folder.new'), onSelect: () => runShortcut('folder.new') }]),
    { separator: true },
    { id: 'save', label: tr('Zapisz'), shortcut: hint('editor.save'), disabled: !doc || !textTab || !(isFileDirty(doc) || !!doc.untitled), onSelect: () => { if (doc) void saveFile(doc.id); } },
    { id: 'save-as', label: tr('Zapisz jako…'), shortcut: hint('editor.saveAs'), disabled: !textTab, onSelect: () => { if (doc) void saveFileAs(doc.id); } },
    { id: 'close-tab', label: tr('Zamknij kartę'), shortcut: hint('tab.close'), disabled: !frontKey(), onSelect: () => runShortcut('tab.close') },
  ];
}

function editMenu(): MenuItem[] {
  const target = editTargetOf(remembered);
  const mac = window.mc.platform === 'darwin';
  const item = (label: string, command: EditCommand, keys?: string): MenuItem =>
    ({ id: command, label, shortcut: keys, disabled: !editEnabled(target, command), onSelect: () => void runEdit(target, command) });
  // Find: in a terminal its own find (Mod+Shift+F), elsewhere the editor's or the file's (Mod+F).
  const findHint = target.kind === 'terminal' ? hint('terminal.find') : editHint('Mod+F');
  return [
    item(tr('Cofnij'), 'undo', editHint('Mod+Z')),
    item(tr('Wykonaj ponownie'), 'redo', editHint(mac ? 'Mod+Shift+Z' : 'Mod+Y')),
    { separator: true },
    item(tr('Wytnij'), 'cut', editHint('Mod+X')),
    item(tr('Kopiuj'), 'copy', editHint('Mod+C')),
    item(tr('Wklej'), 'paste', editHint('Mod+V')),
    item(tr('Zaznacz wszystko'), 'selectAll', editHint('Mod+A')),
    { separator: true },
    item(tr('Znajdź'), 'find', findHint),
    { id: 'conversations', label: tr('Szukaj w rozmowach Claude i Codex…'), shortcut: hint('conversations.search'), onSelect: () => runShortcut('conversations.search') },
  ];
}

/** The tools on the right, in the order of their icons. */
const toolItems = (): MenuItem[] =>
  HOME_TOOLS.map((id) => ({ id: `tool-${id}`, label: tr(RIGHT_TABS[id].title), disabled: !canOpenTool(id), onSelect: () => { openTool(id); } }));

function viewMenu(): MenuItem[] {
  const zoom = uiZoom();
  const isCli = getAppMode() === 'cli';
  const project = getS().projects.some((p) => p.id === getS().activeProjectId);
  return [
    { id: 'sidebar', label: tr('Pokaż lub ukryj lewy panel'), shortcut: hint('sidebar.toggle'), onSelect: () => runShortcut('sidebar.toggle') },
    { id: 'right-panel', label: tr('Pokaż lub ukryj prawy panel'), shortcut: hint('rightPanel.toggle'), onSelect: () => runShortcut('rightPanel.toggle') },
    { separator: true },
    ...toolItems(),
    { id: 'library', label: tr('Biblioteka'), shortcut: hint('library.toggle'), onSelect: () => runShortcut('library.toggle') },
    ...(project && isCli ? [{ id: 'team', label: tr('Pokaż lub ukryj zadania agentów'), onSelect: () => toggleTeam() }] : []),
    { separator: true },
    ...(hasIsland() ? [{ id: 'island', label: islandLabel(), onSelect: () => void toggleIsland() }] : []),
    ...(hasDock() ? [{ id: 'dock', label: tr('Pokaż lub ukryj dok agentów'), onSelect: () => void toggleDock() }] : []),
    { id: 'palette', label: tr('Paleta poleceń'), shortcut: hint('palette.open'), onSelect: () => setUi({ palette: true }) },
    { separator: true },
    { id: 'zoom-in', label: tr('Powiększ'), disabled: zoom >= 2, onSelect: () => stepUiZoom(1) },
    { id: 'zoom-out', label: tr('Pomniejsz'), disabled: zoom <= 0.67, onSelect: () => stepUiZoom(-1) },
    { id: 'zoom-reset', label: tr('Rzeczywisty rozmiar'), shortcut: `${Math.round(zoom * 100)}%`, disabled: zoom === 1, onSelect: () => setUiZoom(1) },
    { id: 'fullscreen', label: tr('Pełny ekran'), onSelect: () => window.mc.windowControls.toggleFullscreen() },
    ...(isCli ? [{ id: 'maximize-cell', label: tr('Maksymalizuj / przywróć komórkę'), shortcut: hint('cell.maximize'), disabled: !project, onSelect: () => runShortcut('cell.maximize') }] : []),
  ];
}

export function menuItems(id: MenuId): MenuItem[] {
  return id === 'app' ? appItems() : id === 'file' ? fileMenu() : id === 'edit' ? editMenu() : viewMenu();
}

/** The menu of the logo where the bar has no room for the others: it begins with them. */
export const foldedItems = (): MenuItem[] => [
  ...MENU_IDS.filter((id) => id !== 'app').map((id) => ({ id, label: menuTitle(id), submenu: menuItems(id) })),
  { separator: true },
  ...appItems(),
];
