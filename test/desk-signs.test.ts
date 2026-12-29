// The desktop draws what an agent does with its own few lines, because the icons of the window are too large for its pages.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import views from './fixtures/desk-views.json';
import type { DeskSign, Doing } from '../src/shared/desk';
import { translate, type MessageKey } from '../src/shared/i18n';
import { MARK_PARTS } from '../src/shared/stateMarks';
import { DOINGS, stateOf } from '../src/renderer/src/desk/signs';
import { ICONS, type IconDef } from '../src/renderer/src/ui/icons/registry';

/** The icon of the window for each; thinking has none there. */
const ICON_OF: Record<Exclude<Doing, 'think'>, keyof typeof ICONS> = { read: 'eye', write: 'edit', run: 'terminal', web: 'search' };
/** Numbers of a path, so 1.8 and 1.80 are the same drawing. */
const drawn = (d: readonly string[]) => d.map((path) => path.replace(/-?\d*\.?\d+/g, (one) => ` ${Number(one)} `).replace(/\s+/g, ' '));

describe('the signs beside the faces of the desktop', () => {
  it.each(Object.entries(ICON_OF) as [Exclude<Doing, 'think'>, keyof typeof ICONS][])('%s is drawn as the icon %s', (doing, name) => {
    const icon: IconDef = ICONS[name];
    expect([DOINGS[doing].box, drawn(DOINGS[doing].d)]).toEqual([icon.viewBox ?? 16, drawn(icon.d)]);
  });

  it('knows every sign Rust may send: a state has a mark, the rest is something the agent does', () => {
    const rust = readFileSync(join(__dirname, '../src-tauri/crates/unimux-chat/src/doing.rs'), 'utf8');
    const doings = /enum Doing \{([^}]*)\}/.exec(rust)![1].replace(/\/\/.*$/gm, '').match(/\w+/g)!.map((one) => one.toLowerCase());
    expect(Object.keys(DOINGS).sort()).toEqual(doings.sort());
    for (const state of ['ask', 'done', 'error', 'limit'] satisfies DeskSign[]) expect(MARK_PARTS[stateOf(state)!], state).toBeDefined();
    for (const doing of Object.keys(DOINGS) as Doing[]) expect(stateOf(doing), doing).toBeNull();
  });

  it('has a word for every one in every language, and the fixture uses those words', () => {
    const rust = readFileSync(join(__dirname, '../src-tauri/crates/unimux-app/src/desk/island_model.rs'), 'utf8');
    const words = [...rust.matchAll(/Some\(Doing::(\w+)\) => "([^"]+)"/g)].map(([, , word]) => word);
    expect(words).toHaveLength(Object.keys(DOINGS).length);
    for (const word of words) {
      const all = (['en', 'de', 'es', 'fr', 'pt'] as const).map((language) => translate(language, word as MessageKey));
      expect(all, word).not.toContain(word);
      expect(all.every(Boolean), word).toBe(true);
    }
    for (const word of ['Uruchamia polecenie', 'Szuka w internecie', 'Myśli']) {
      expect(words).toContain(word);
      expect(views.island.working.label).toContain(word);
    }
  });
});
