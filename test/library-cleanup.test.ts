import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../src/renderer/src');
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));

describe('the Library replaced the Snippets and Notes panels', () => {
  it('leaves no old panel, snippet modal or right-column order behind', () => {
    for (const gone of ['components/SnippetPanel.tsx', 'components/NotesPanel.tsx', 'noteMenu.ts']) expect(existsSync(join(root, gone)), gone).toBe(false);
    const source = files(root).filter((f) => /\.(ts|tsx)$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
    // The snippet modal's kind; the SSH autocomplete's suggestion kind 'snippet' (terminals/sshAutocomplete.ts) is another thing.
    for (const name of ['SnippetPanel', 'NotesPanel', 'rightPanelOrder', 'RIGHT_ORDER_KEY', "kind: 'snippet'; snippetId", "kind: 'snippet', snippetId", "modal.kind === 'snippet'", 'SnippetEditor']) expect(source.includes(name), name).toBe(false);
  });
});
