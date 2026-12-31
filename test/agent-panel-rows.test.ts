// Which rows the settings of an agent and of a group have, and what a page of them puts into the file (1.3.0).
import { describe, expect, it } from 'vitest';
import { isBestSpeaker, SPEAKERS, speakerWords } from '../src/shared/voice';
import { translate } from '../src/shared/i18n';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer.
const src = '../src/renderer/src/';
const { rowsOf } = await import(/* @vite-ignore */ `${src}catalog/agentPanel/rows`);
type PanelKind = 'own' | 'project' | 'builtin' | 'plain' | 'group';
interface PanelHas { accounts: boolean; limit: boolean; voice: boolean; usage: boolean }

const ALL: PanelHas = { accounts: true, limit: true, voice: true, usage: true };
const thread = { id: 't' };
const shown = (kind: PanelKind, has = ALL, chat: typeof thread | null = thread, hasFacts = true) => rowsOf(kind, chat, has, hasFacts).map(({ label, rows }: { label?: string; rows: string[] }) => [label, rows.join(' ')]);

describe('the rows of the settings', () => {
  const work = ['Praca', 'model permission accounts limit'];
  const daily = ['Na co dzień', 'routines files voice bell results usage'];
  const chat = ['Ten czat', 'facts more'];
  it.each<[PanelKind, unknown[]]>([
    ['own', [work, ['Kim jest i co umie', 'look instructions skills starters'], daily, chat]],
    ['project', [work, ['Kim jest i co umie', 'instructions skills starters'], daily, chat]],
    ['builtin', [work, daily, chat]],
    // Its file is broken or gone: only the chat goes on.
    ['plain', [['Praca', 'model permission'], chat]],
    ['group', [['Agenci', 'members addMember'], ['Praca', 'groupName parallel bell'], chat]],
  ])('%s', (kind, rows) => expect(shown(kind)).toEqual(rows));

  it('of an empty chat have nothing of the chat but the way to the editor', () => {
    expect(shown('own', ALL, null).at(-1)).toEqual([undefined, 'more']);
    expect(shown('builtin', ALL, null)).toEqual([work, daily]);
    expect(shown('own', ALL, thread, false).at(-1)).toEqual(['Ten czat', 'more']);
  });
  it('leave out what this app or this provider cannot do', () => {
    expect(shown('builtin', { accounts: false, limit: false, voice: false, usage: false })).toEqual([['Praca', 'model permission'], ['Na co dzień', 'routines files bell results'], chat]);
  });
});

it('the voices come with the best two first, and are counted in that order', () => {
  const names = SPEAKERS.map((id) => { const { key, params } = speakerWords(id); return `${id} ${translate('pl', key, params)}${isBestSpeaker(id) ? ' *' : ''}`; });
  expect(names).toEqual(['f2 Kobiecy 1 *', 'm2 Męski 1 *', 'f1 Kobiecy 2', 'm1 Męski 2']);
});
