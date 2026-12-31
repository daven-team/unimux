import { useEffect, useRef } from 'react';
import { registerEditorFocus, registerEditorLine, treeOpen } from '../files';
import { currentTheme, onThemeChange } from '../theme/theme';
import { mayTakeFocus } from '../ui/layers';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, ViewPlugin } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { HighlightStyle, indentUnit, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { styleTags, tags } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { yaml } from '@codemirror/legacy-modes/mode/yaml';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { go } from '@codemirror/legacy-modes/mode/go';
import { rust } from '@codemirror/legacy-modes/mode/rust';
import { c, cpp, java, csharp } from '@codemirror/legacy-modes/mode/clike';
import { standardSQL } from '@codemirror/legacy-modes/mode/sql';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { minimalChange } from '../../../shared/textDiff';
import { editorFind, openEditorFind } from './editorFind';
import type { FileFinder } from './MarkdownPreview';
import './file-workspace.css';

/** .env files: `# comments`, `export KEY=value`, quoted values and ${VAR} references. */
const dotenv = StreamLanguage.define<{ value: boolean }>({
  startState: () => ({ value: false }),
  token(stream, state) {
    if (stream.sol()) state.value = false;
    if (!state.value) {
      if (stream.eatSpace()) return null;
      if (stream.peek() === '#') { stream.skipToEnd(); return 'comment'; }
      if (stream.match(/^export\s+/)) return 'keyword';
      if (stream.match(/^[A-Za-z_][\w.-]*/)) return 'propertyName';
      if (stream.eat('=')) { state.value = true; return 'operator'; }
      stream.next();
      return 'invalid';
    }
    if (stream.eatSpace()) return null;
    const quote = stream.peek();
    if (quote === '"' || quote === "'") {
      stream.next();
      let escaped = false;
      for (let ch = stream.next(); ch != null; ch = stream.next()) {
        if (ch === quote && !escaped) break;
        escaped = quote === '"' && ch === '\\' && !escaped;
      }
      return 'string';
    }
    if (stream.match(/^\$\{[^}]*\}|^\$[A-Za-z_]\w*/)) return 'variableName';
    if (stream.peek() === '#' && stream.pos > 0 && /\s/.test(stream.string[stream.pos - 1] ?? '')) { stream.skipToEnd(); return 'comment'; }
    if (stream.match(/^-?\d+(\.\d+)?(?=\s|$)/)) return 'number';
    if (stream.match(/^(true|false|null)(?=\s|$)/i)) return 'bool';
    stream.next();
    return 'string';
  },
  languageData: { commentTokens: { line: '#' } },
});

function languageForFile(path: string): Extension {
  const name = path.split('/').pop()?.toLowerCase() ?? '';
  if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env') || name === '.envrc') return dotenv;
  const extension = path.split('.').pop()?.toLowerCase();
  if (['js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx'].includes(extension ?? '')) {
    return javascript({ typescript: ['ts', 'mts', 'cts', 'tsx'].includes(extension!), jsx: ['jsx', 'tsx'].includes(extension!) });
  }
  switch (extension) {
    case 'json': case 'jsonc': return json();
    case 'css': return css();
    case 'html': case 'htm': case 'svg': return html();
    // GFM: "- [x]" is a task box (drawn like the list mark), not a link.
    case 'md': case 'markdown': return markdown({ base: markdownLanguage, extensions: [{ props: [styleTags({ TaskMarker: tags.processingInstruction })] }] });
    case 'py': case 'pyw': return python();
    case 'yaml': case 'yml': return StreamLanguage.define(yaml);
    case 'sh': case 'bash': case 'zsh': return StreamLanguage.define(shell);
    case 'ps1': case 'psm1': case 'psd1': return StreamLanguage.define(powerShell);
    case 'go': return StreamLanguage.define(go);
    case 'rs': return StreamLanguage.define(rust);
    case 'c': case 'h': return StreamLanguage.define(c);
    case 'cpp': case 'hpp': case 'cc': return StreamLanguage.define(cpp);
    case 'java': return StreamLanguage.define(java);
    case 'cs': return StreamLanguage.define(csharp);
    case 'sql': return StreamLanguage.define(standardSQL);
    case 'toml': return StreamLanguage.define(toml);
    case 'env': case 'properties': case 'ini': case 'cfg': case 'conf': return dotenv;
    default: return [];
  }
}

const colors = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: 'var(--syntax-keyword)' },
  { tag: [tags.string, tags.regexp], color: 'var(--syntax-string)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--syntax-literal)' },
  { tag: [tags.comment], color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--syntax-function)' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: 'var(--syntax-type)' },
  { tag: [tags.propertyName, tags.attributeName], color: 'var(--syntax-property)' },
  { tag: [tags.tagName], color: 'var(--syntax-tag)' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--syntax-punctuation)' },
  { tag: [tags.heading], color: 'var(--syntax-function)', fontWeight: 'bold' },
  { tag: [tags.link, tags.url], color: 'var(--syntax-type)', textDecoration: 'underline' },
  { tag: [tags.invalid], color: 'var(--syntax-invalid)' },
]));
const LOOK: Parameters<typeof EditorView.theme>[0] = {
  '&': { height: '100%', backgroundColor: 'var(--surface-page)', color: 'var(--text-primary)', fontSize: 'calc(var(--text-md) * var(--file-zoom, 1))' },
  '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono)', lineHeight: '1.7' },
  '.cm-content': { padding: 'var(--space-5) 0', caretColor: 'var(--text-primary)' },
  '.cm-line': { padding: '0 var(--space-6)' },
  // The gutter stays opaque: long lines scroll under it.
  '.cm-gutters': { backgroundColor: 'var(--surface-page)', color: 'var(--text-muted)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '42px', padding: '0 var(--space-5) 0 var(--space-4)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--surface-hover)', color: 'var(--text-secondary)' },
  '.cm-activeLine': { backgroundColor: 'var(--surface-hover)' },
  // Two fills on top of each other would leave the code in them too little contrast.
  '&.cm-selecting .cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-cursor': { borderLeftColor: 'var(--text-primary)' },
  '&.cm-focused': { outline: 'none' },
  // The first selector is as specific as CodeMirror's own rule for a focused editor.
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'var(--accent-soft)' },
  '&.cm-focused .cm-matchingBracket, .cm-matchingBracket': { backgroundColor: 'var(--surface-active)', outline: '1px solid var(--text-muted)' },
  '&.cm-focused .cm-nonmatchingBracket, .cm-nonmatchingBracket': { backgroundColor: 'var(--status-danger-soft)' },
  '.cm-panels, .cm-tooltip': { backgroundColor: 'var(--surface-popover)', color: 'var(--text-primary)', borderColor: 'var(--border-subtle)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent-soft)', color: 'var(--accent-text)' },
  '.cm-foldPlaceholder': { padding: '0 var(--space-2)', backgroundColor: 'var(--surface-track)', border: 'none', borderRadius: 'var(--radius-xs)', color: 'var(--text-secondary)' },
  // The find widget (editorFind.tsx) floats at the top right over the text instead of pushing it down like a panel.
  '.cm-panels.cm-panels-top': { position: 'absolute', top: '0', left: 'auto', right: '0', maxWidth: '100%', zIndex: 'var(--z-sticky)', backgroundColor: 'transparent', border: 'none' },
  '.cm-find-panel .find-widget': { position: 'relative', top: 'auto', right: 'auto', maxWidth: 'none', margin: 'var(--space-3) var(--space-7) 0 var(--space-4)' },
  '.cm-searchMatch': { backgroundColor: 'var(--find-match)' },
  '.cm-searchMatch.cm-searchMatch-selected, .cm-searchMatch-selected .cm-searchMatch': { backgroundColor: 'var(--find-current, var(--status-warning))', color: 'var(--text-on-find, var(--text-on-accent))' },
  '.cm-searchMatch-selected *': { color: 'var(--text-on-find, var(--text-on-accent))' },
  // The other places of the selected word (basicSetup's highlightSelectionMatches): a faint fill with a frame instead of CodeMirror's
  // green, so comments and strings stay readable; hidden while the find widget reports an invalid expression (editorFind.tsx).
  '.cm-selectionMatch': { backgroundColor: 'var(--surface-active)', outline: '1px solid var(--border-subtle)' },
  '.cm-searchMatch .cm-selectionMatch': { backgroundColor: 'transparent', outline: 'none' },
  '&.cm-find-invalid .cm-selectionMatch': { backgroundColor: 'transparent', outline: 'none' },
};
// Our colours are variables and follow the theme by themselves; CodeMirror's own, for what we do not style, are told which one it is.
const looks = { dark: EditorView.theme(LOOK, { dark: true }), light: EditorView.theme(LOOK, { dark: false }) };
const scheme = new Compartment();
const followTheme = ViewPlugin.define((view) => ({ destroy: onThemeChange(() => view.dispatch({ effects: scheme.reconfigure(looks[currentTheme()]) })) }));
const SELECTING = { class: 'cm-selecting' };
const NOT_SELECTING = {};
const selecting = EditorView.editorAttributes.compute(['selection'], ({ selection }) => (selection.ranges.some((range) => !range.empty) ? SELECTING : NOT_SELECTING));

/** The look of every editor, for the extensions of a new one. */
export const editorLook = (): Extension => [scheme.of(looks[currentTheme()]), followTheme, selecting, colors];

export function CodeEditor({ id, path, text, wrap, onChange, finder }: { id: string; path: string; text: string; wrap: boolean; onChange: (text: string) => void; finder?: FileFinder }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;
  const wrapping = useRef(new Compartment());
  /** The text the editor reported last: when it comes back as `text`, the editor already shows it (no second toString). */
  const emitted = useRef<string | null>(null);
  useEffect(() => {
    emitted.current = null;
    const editor = new EditorView({ parent: host.current!, state: EditorState.create({ doc: text, extensions: [
      editorFind(), basicSetup, editorLook(), languageForFile(path), indentUnit.of('  '), keymap.of([indentWithTab]),
      EditorView.contentAttributes.of({ 'aria-label': path, spellcheck: 'false' }),
      wrapping.current.of(wrap ? EditorView.lineWrapping : []),
      EditorView.updateListener.of(update => { if (update.docChanged) { const value = update.state.doc.toString(); emitted.current = value; changed.current(value); } }),
    ] }) });
    view.current = editor;
    // Opening or renaming a file from the Files panel keeps the keyboard in the tree (F2, Delete, Ctrl+C...), unless it was opened with Enter.
    const wanted = treeOpen.keyboard || !(treeOpen.hold || document.activeElement?.closest?.('.project-explorer'));
    if (wanted && mayTakeFocus(host.current)) editor.focus();
    treeOpen.keyboard = false;
    return () => { view.current = null; editor.destroy(); };
  }, [path]);
  // A double click on the file in the tree when its editor is already on screen (files.ts focusFileEditor).
  useEffect(() => registerEditorFocus(id, () => view.current?.focus()), [id]);
  // A file named in a terminal opens at its line (cellFiles.ts).
  useEffect(() => registerEditorLine(id, (line) => {
    const editor = view.current;
    if (!editor) return;
    const { from } = editor.state.doc.line(Math.min(Math.max(1, line), editor.state.doc.lines));
    editor.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
    editor.focus();
  }), [id, path]);
  // Ctrl+F with the keyboard outside the text (the toolbar, the tab): FileEditor asks the editor to open its find widget.
  useEffect(() => {
    if (!finder) return;
    finder.current = (replace) => { if (view.current) openEditorFind(view.current, replace); };
    return () => { finder.current = null; };
  }, [finder]);
  useEffect(() => {
    const editor = view.current;
    if (!editor || text === emitted.current) return;
    // Only the changed middle is replaced (a file rewritten on disk): the cursor and the scroll position stay where they were.
    const current = editor.state.doc.toString();
    if (current !== text) editor.dispatch({ changes: minimalChange(current, text) });
  }, [text]);
  useEffect(() => { view.current?.dispatch({ effects: wrapping.current.reconfigure(wrap ? EditorView.lineWrapping : []) }); }, [wrap]);
  return <div ref={host} className="code-editor file-workspace-code" />;
}
