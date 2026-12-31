import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canAskAside, canCompact, usedPercent } from '../src/shared/contextUse';

const host = { isSmall: false, openAside: vi.fn() as ((threadId: string) => void) | undefined };
const on = { screenPicture: true };
vi.mock('../src/renderer/src/agent/chatHost', () => ({ chatHost: () => host }));
vi.mock('../src/renderer/src/features', () => ({ featureOn: (id: 'screenPicture') => on[id] }));
vi.mock('../src/renderer/src/i18n', () => ({ tr: (key: string) => key }));
vi.mock('../src/renderer/src/agent/newChat', () => ({ askNewChat: vi.fn(), newChatLabel: () => 'Nowy wątek' }));
vi.mock('../src/renderer/src/agent/screenPicture', () => ({ askScreen: vi.fn() }));
// Computed paths keep tsc (tsconfig.node.json, no jsx) out of the renderer.
const load = (path: string) => import(/* @vite-ignore */ `../src/renderer/src/agent/${path}`);
const { plusItems }: { plusItems: (context: Context) => Item[] } = await load('composer/plusMenu');
const { typedCommand }: { typedCommand: (text: string) => object | null } = await load('typedCommands');

type Item = { separator: true } | { id: string; label?: string; testId?: string; disabled?: boolean; description?: string };
interface Context {
  id: string; threadId: string | null; isGroup: boolean; sees: boolean | null; canAside: boolean; isAnswered: boolean; canWait: boolean; laterKey: string;
  talk?: { isOn: boolean; run(): void }; addFiles(): void; listSkills(): void; sendLater(): void;
}
const context = (more: Partial<Context> = {}): Context => ({
  id: 't1', threadId: 't1', isGroup: false, sees: true, canAside: true, isAnswered: true, canWait: false, laterKey: 'Ctrl+Enter', addFiles: vi.fn(), listSkills: vi.fn(), sendLater: vi.fn(), ...more,
});
/** The rows as ids; `|` is a line, `-` in front one that cannot be picked. */
const rows = (more?: Partial<Context>) => plusItems(context(more)).map((item) => ('separator' in item ? '|' : `${item.disabled ? '-' : ''}${item.id}`)).join(' ');

describe('the menu of the plus', () => {
  beforeEach(() => {
    Object.assign(host, { isSmall: false, openAside: vi.fn() });
    on.screenPicture = true;
  });

  it('has what the chat can do', () => {
    expect(rows()).toBe('file screen prompt | aside new');
    expect(rows({ canWait: true })).toBe('file screen prompt | aside new | later');
    expect(rows({ isAnswered: false })).toBe('file screen prompt | -aside new');
    expect(rows({ canAside: false })).toBe('file screen prompt | new');
    expect(rows({ sees: false })).toBe('file -screen prompt | aside new');
    expect(rows({ sees: null })).toBe('file screen prompt | aside new');
  });

  it('has no row for what is not there: a switch, a group, an empty chat, the small chat', () => {
    expect(rows({ isGroup: true, canWait: true })).toBe('file screen prompt | later');
    expect(rows({ id: 'draft:a:p', threadId: null })).toBe('file screen prompt');
    on.screenPicture = false;
    expect(rows()).toBe('file prompt | aside new');
    Object.assign(host, { isSmall: true, openAside: undefined });
    expect(rows()).toBe('file | new');
  });

  it('offers the conversation where the composer has no room for its button', () => {
    const run = vi.fn();
    expect(rows({ talk: { isOn: false, run } })).toBe('file screen prompt talk | aside new');
    const label = (isOn: boolean) => plusItems(context({ talk: { isOn, run } })).flatMap((item) => ('id' in item && item.testId === 'chat-add-talk' ? [item.label] : []));
    expect([label(false), label(true)]).toEqual([['Rozpocznij rozmowę głosową'], ['Zakończ rozmowę']]);
  });

  it('says why a row cannot be picked', () => {
    const about = (more: Partial<Context>) => plusItems(context(more)).flatMap((item) => ('id' in item && item.disabled ? [item.description] : []));
    expect(about({ sees: false, isAnswered: false })).toEqual(['Ten agent nie widzi obrazów.', 'Najpierw poczekaj na pierwszą odpowiedź agenta.']);
  });
});

describe('a typed command', () => {
  it('is an exact word', () => {
    expect(['/compact', ' /new\n', '/clear', '/btw', '/btw  what is\nthis? '].map(typedCommand)).toEqual([
      { kind: 'compact' }, { kind: 'new' }, { kind: 'new' }, { kind: 'aside', question: '' }, { kind: 'aside', question: 'what is\nthis?' },
    ]);
    for (const text of ['', 'compact', '/compact now', '/Compact', '/news', '/btwx', 'say /new', '/new\nmore']) expect(typedCommand(text), text).toBeNull();
  });
});

describe('the context', () => {
  const caps = { images: true, reasoning: true } as unknown as Parameters<typeof canCompact>[1];
  it('is something an agent can do something about, as its session says or as its kind does', () => {
    for (const can of [canCompact, canAskAside]) {
      expect((['claude-stream-json', 'codex-app-server', 'pi-rpc', 'acp', null] as Parameters<typeof canCompact>[0][]).map((transport) => can(transport, null))).toEqual([true, true, true, false, false]);
      expect(can('acp', caps)).toBe(false);
    }
    expect([canCompact('acp', { ...caps!, compact: true }), canAskAside('acp', { ...caps!, compact: true }), canAskAside('claude-stream-json', { ...caps!, side: false })]).toEqual([true, false, false]);
  });

  it('is a whole part of its window', () => {
    expect([[15_400, 200_000], [0, 200_000], [250_000, 200_000], [5, 0]].map(([used, window]) => usedPercent({ used, window }))).toEqual([8, 0, 100, 0]);
  });
});
