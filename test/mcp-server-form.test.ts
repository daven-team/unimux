// @vitest-environment jsdom
// The form of an MCP server (1.3.0, plan 09 AD-3.4): the pure model, then the page over the real store and a stub of the bridge.
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defFromForm, formFromDef, formProblems, secretsToWrite, type McpServerForm } from '../src/renderer/src/catalog/mcpServerForm';
import type { McpServerDef, McpServerImport, McpServerTestResult } from '../src/shared/mcpServers';
import { defaultState, updateSettings } from '../src/shared/state';
import { axeViolations, mount, typeInto, type Mounted } from './helpers/dom';

const EMPTY: McpServerForm = formFromDef(null);
const GH: McpServerDef = { id: 's1', name: 'gh', transport: 'stdio', command: 'npx', args: ['-y', 'gh-mcp'], enabled: true, scope: {} };

describe('the form model', () => {
  it('refuses the reserved name and taken names', () => {
    expect(formProblems({ ...EMPTY, name: 'Unimux', command: 'x' }, [])).toContain('Nazwa unimux jest zarezerwowana');
    expect(formProblems({ ...EMPTY, name: 'gh', command: 'x' }, [GH])).toContain('Serwer o tej nazwie już istnieje');
    expect(formProblems({ ...EMPTY, name: 'GH', command: 'x' }, [GH])).toContain('Serwer o tej nazwie już istnieje');
    expect(formProblems({ ...EMPTY, name: 'gh', command: 'x' }, [])).toEqual([]);
  });
  it('flags a secret name another server uses', () => {
    expect(formProblems({ ...EMPTY, name: 'b', command: 'x', secretEnv: [{ name: 'API_KEY', value: '' }] }, [{ ...GH, secretEnv: ['API_KEY'] }]))
      .toContain('Zmienną sekretną API_KEY ma już serwer gh');
  });
  it('refuses a secret under a name the agent itself reads, and says what to do', () => {
    const secretEnv = [{ name: 'OPENAI_API_KEY', value: '' }, { name: 'mc_cell_id', value: '' }];
    expect(formProblems({ ...EMPTY, name: 'b', command: 'x', secretEnv }, [])).toEqual([
      'Zmiennej OPENAI_API_KEY używa sam agent. Nazwij sekret np. MCP_OPENAI_API_KEY, a zmiennej środowiskowej OPENAI_API_KEY daj wartość ${MCP_OPENAI_API_KEY}.',
      'Tej zmiennej nie można ustawić',
    ]);
    // What the text says works.
    const env = [{ name: 'OPENAI_API_KEY', value: '${MCP_OPENAI_API_KEY}' }];
    expect(formProblems({ ...EMPTY, name: 'b', command: 'x', env, secretEnv: [{ name: 'MCP_OPENAI_API_KEY', value: '' }] }, [])).toEqual([]);
    const draft = formFromDef(null, { name: 'openai', transport: 'http', url: 'https://x', askHeaders: ['Authorization'] });
    expect(draft.secretEnv).toEqual([{ name: 'MCP_OPENAI_AUTHORIZATION', value: '' }]);
  });
  it('flags a missing command or address and variables that cannot be set', () => {
    expect(formProblems({ ...EMPTY, name: 'b' }, [])).toEqual(['Podaj polecenie']);
    expect(formProblems({ ...EMPTY, name: 'b', transport: 'http', url: 'ftp://x' }, [])).toEqual(['Podaj adres http lub https']);
    const env = [{ name: 'Path', value: 'x' }, { name: '1x', value: '' }, { name: 'K', value: '' }, { name: '', value: '' }];
    expect(formProblems({ ...EMPTY, name: 'b', command: 'x', env, secretEnv: [{ name: 'k', value: '' }] }, []))
      .toEqual(['Tej zmiennej nie można ustawić', 'Nieprawidłowa nazwa zmiennej', 'Ta zmienna już jest na liście']);
    expect(formProblems({ ...EMPTY, name: 'b', transport: 'http', url: 'https://x', headers: [{ header: 'Authorization', env: 'GONE' }] }, []))
      .toEqual(['Wybierz zmienną dla nagłówka']);
  });
  it('says so instead of losing what is over the limits of the settings', () => {
    const args = Array.from({ length: 65 }, (_, i) => `a${i}`).join('\n');
    expect(formProblems({ ...EMPTY, name: 'b', command: 'x', args }, [])).toEqual(['Serwer ma za dużo pozycji albo zbyt długie wartości']);
    expect(formProblems({ ...EMPTY, name: 'b', command: 'x' }, Array.from({ length: 50 }, (_, i) => ({ ...GH, name: `s${i}` })))).toEqual(['Można mieć najwyżej 50 serwerów MCP']);
  });
  it('never puts secret values into the definition', () => {
    const def = defFromForm({ ...EMPTY, name: 'b', command: 'x', secretEnv: [{ name: 'K', value: 'v' }] });
    expect(JSON.stringify(def)).not.toContain('"v"');
    expect(secretsToWrite({ ...EMPTY, secretEnv: [{ name: 'K', value: 'v' }, { name: 'L', value: '' }] })).toEqual([{ name: 'K', value: 'v' }]);
  });
  it('keeps a definition that was not changed, arguments that do not fit in lines too', () => {
    const full: McpServerDef = { ...GH, args: ['-c', 'a\nb', ''], env: [{ name: 'A', value: '1' }], secretEnv: ['K'], scope: { projects: ['p1'] } };
    expect(defFromForm(formFromDef(full))).toEqual(full);
    expect(defFromForm({ ...formFromDef(full), args: ' -x \n\n y z ' }).args).toEqual(['-x', 'y z']);
    const http: McpServerDef = { id: 's2', name: 'api', transport: 'http', url: 'https://x/mcp', secretEnv: ['K'], headersFromEnv: [{ header: 'Authorization', env: 'K' }], enabled: true, scope: {} };
    expect(defFromForm(formFromDef(http))).toEqual(http);
  });
  it('a draft prefills the form without values', () => {
    expect(formFromDef(null, { name: 'x', transport: 'stdio', command: 'npx', askEnv: ['K'] }).secretEnv).toEqual([{ name: 'K', value: '' }]);
    const http = formFromDef(null, { name: 'my-api', transport: 'http', url: 'https://x', askHeaders: ['X-Api-Key'] });
    expect(http.headers).toEqual([{ header: 'X-Api-Key', env: 'MY_API_X_API_KEY' }]);
    expect(http.secretEnv).toEqual([{ name: 'MY_API_X_API_KEY', value: '' }]);
    expect(formProblems(http, [])).toEqual([]);
  });
});

describe('the page', () => {
  const calls: unknown[][] = [];
  const log = <T>(name: string, answer: (...args: any[]) => T) => vi.fn(async (...args: unknown[]) => { calls.push([name, ...args]); return answer(...args); });
  const api = {
    test: log('test', (): McpServerTestResult => ({ ok: true, tools: ['echo', 'ping'], ms: 12 })),
    importPreview: log('import', (): McpServerDef[] => []),
    setSecret: log('setSecret', () => ({ ok: true })),
    secretNames: log('secretNames', (): string[] => []),
  };
  // A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's .tsx files.
  const base = '../src/renderer/src/';
  let Page: any; let views: any; let store: any; let h: any; let ConfirmHost: any; let ContextMenuHost: any;
  let view: Mounted | null = null;
  beforeAll(async () => {
    vi.stubGlobal('mc', {
      platform: 'win32',
      mcpServers: api,
      features: async () => ({ agentMode: true }),
      catalog: { list: async () => [
        { agentRef: 'builtin:claude', scope: 'builtin', problems: [], def: { unimux: null } }, { agentRef: 'unimux:reviewer', scope: 'unimux', problems: [], def: { unimux: { displayName: 'Diff reader' } } },
      ] },
      applyStateEdit: () => { calls.push(['edit']); return new Promise(() => undefined); },
      loadState: async () => store.getS(),
      loadSnapshot: () => new Promise(() => undefined),
      on: () => () => undefined,
    });
    Element.prototype.scrollIntoView ??= () => undefined;
    Page = (await import(/* @vite-ignore */ `${base}catalog/McpServersPage`)).default;
    views = await import(/* @vite-ignore */ `${base}catalog/views`);
    store = await import(/* @vite-ignore */ `${base}store`);
    ({ ConfirmHost } = await import(/* @vite-ignore */ `${base}ui/ConfirmDialog`));
    ({ ContextMenuHost } = await import(/* @vite-ignore */ `${base}ui/ContextMenu`));
    h = (await import('react')).createElement;
  }, 60_000);

  const find = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
  const click = (id: string) => act(async () => find(id).click());
  const servers = (): McpServerDef[] | undefined => store.getS().settings.mcpServers;
  const open = async (list?: McpServerDef[]) => {
    store.useStore.setState({ s: updateSettings(defaultState('win32'), { language: 'pl', ...(list ? { mcpServers: list } : {}) }) });
    view = await mount(h('div', null, h(Page), h(ConfirmHost), h(ContextMenuHost)));
    calls.length = 0;
  };
  beforeEach(() => { api.setSecret.mockClear(); });
  afterEach(async () => { await view?.unmount(); view = null; });

  it('lists the servers and turns one off', async () => {
    await open([GH]);
    expect(find('mcp-server-row-s1').textContent).toContain('gh');
    expect(find('mcp-server-row-s1').textContent).toContain('Wszędzie');
    expect(await axeViolations(find('mcp-servers-page'))).toEqual([]);
    await click('mcp-server-enable-s1');
    expect(servers()).toEqual([{ ...GH, enabled: false }]);
  });

  it('says which agents get a server by the names the user knows', async () => {
    await open([{ ...GH, scope: { agents: ['unimux:reviewer', 'builtin:claude', 'user:gone'] } }]);
    expect(find('mcp-server-row-s1').textContent).toContain('Diff reader, Claude Code, gone');
  });

  it('saves the definition first, then each typed secret', async () => {
    await open();
    await click('mcp-server-add');
    await click('mcp-server-save');
    expect(find('dialog-mcp-server').textContent).toContain('Podaj nazwę');
    await typeInto(find<HTMLInputElement>('mcp-server-name'), 'fake');
    await typeInto(find<HTMLInputElement>('mcp-server-command'), 'node');
    await click('mcp-secret-add');
    await typeInto(find<HTMLInputElement>('mcp-secret-name'), 'FAKE_KEY');
    await typeInto(find<HTMLInputElement>('mcp-secret-value'), 's3cret');
    expect(await axeViolations(find('dialog-mcp-server'))).toEqual([]);

    await click('mcp-server-test');
    expect(find('mcp-server-test-result').textContent).toContain('echo');
    expect(calls.at(-1)).toEqual(['test', expect.objectContaining({ name: 'fake', secretEnv: ['FAKE_KEY'] }), [{ name: 'FAKE_KEY', value: 's3cret' }]]);

    calls.length = 0;
    await click('mcp-server-save');
    const [saved] = servers()!;
    expect(saved).toMatchObject({ name: 'fake', command: 'node', secretEnv: ['FAKE_KEY'], enabled: true });
    expect(calls).toEqual([['edit'], ['setSecret', saved.id, 'FAKE_KEY', 's3cret']]);
    expect(JSON.stringify(store.getS())).not.toContain('s3cret');
    expect(find('dialog-mcp-server')).toBeNull();
  });

  it('explains both ways to connect and where the program is looked for', async () => {
    await open();
    await click('mcp-server-add');
    expect(find('mcp-transport-hint').textContent).toContain('program na tym komputerze');
    expect(find('dialog-mcp-server').textContent).toContain('uruchamiasz też w terminalu (jest w PATH)');
    await click('mcp-transport-http');
    expect(find('mcp-transport-hint').textContent).toContain('łączy się z jego adresem');
  });

  it('keeps the form with the secret that could not be saved', async () => {
    await open([{ ...GH, enabled: false, secretEnv: ['K'] }]);
    await click('mcp-server-open-s1');
    await typeInto(find<HTMLInputElement>('mcp-secret-value'), 'v');
    api.setSecret.mockImplementationOnce(async () => ({ ok: false }));
    await click('mcp-server-save');
    expect(find('mcp-server-secrets-failed').textContent).toContain('K');
    expect(find<HTMLInputElement>('mcp-secret-value').value).toBe('v');
    await click('mcp-server-save');
    expect(find('dialog-mcp-server')).toBeNull();
    expect(servers()![0].enabled).toBe(false);
  });

  it('shows a saved secret as set, and removes it with its row', async () => {
    api.secretNames.mockImplementationOnce(async () => ['K']);
    await open([{ ...GH, secretEnv: ['K'] }]);
    await click('mcp-server-open-s1');
    const value = find<HTMLInputElement>('mcp-secret-value');
    expect([value.value, value.placeholder, find<HTMLInputElement>('mcp-secret-name').readOnly]).toEqual(['', 'ustawiono', true]);
    await click('mcp-secret-remove');
    await click('mcp-server-save');
    expect(api.setSecret.mock.calls).toEqual([['s1', 'K', null]]);
    expect(servers()).toEqual([GH]);
  });

  it('removes a server with its secrets after a question', async () => {
    api.secretNames.mockImplementation(async () => ['K']);
    await open([{ ...GH, secretEnv: ['K'] }]);
    await click('mcp-server-open-s1');
    await click('mcp-server-remove');
    await click('confirm-ok');
    api.secretNames.mockImplementation(async () => []);
    expect(servers()).toBeUndefined();
    expect(api.setSecret.mock.calls).toEqual([['s1', 'K', null]]);
    expect(find('dialog-mcp-server')).toBeNull();
  });

  it('opens a draft in the form', async () => {
    await open();
    await act(async () => views.openMcpServersView({ name: 'x', transport: 'stdio', command: 'npx', askEnv: ['K'] }));
    expect(store.getUi().railView).toBe('mcpServers');
    expect(find<HTMLInputElement>('mcp-server-name').value).toBe('x');
    expect(find<HTMLInputElement>('mcp-secret-name').value).toBe('K');
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });

  it('imports the chosen servers and says which secrets to type', async () => {
    const found: McpServerDef[] = [{ ...GH, id: 'i1', name: 'one', enabled: false, secretEnv: ['X'] }, { ...GH, id: 'i2', name: 'two', enabled: false }];
    api.importPreview.mockImplementationOnce(async (...args) => { calls.push(['import', ...args]); return found; });
    await open([GH]);
    await click('mcp-server-import');
    await click('mcp-import-claudeUser');
    expect(calls).toEqual([['import', 'claudeUser', undefined]]);
    expect(find('dialog-mcp-import').textContent).toContain('X');
    expect(await axeViolations(find('dialog-mcp-import'))).toEqual([]);
    await click('mcp-import-pick-i2');
    await click('mcp-import-add');
    expect(servers()!.map((d) => [d.name, d.enabled])).toEqual([['gh', true], ['one', false]]);
  });

  it('shows the notes of the import and never adds a server it had to skip', async () => {
    const found: McpServerImport[] = [
      { ...GH, id: 'i1', name: 'one', enabled: false, secretEnv: ['X'], notes: [{ key: 'Nie przeniesiono: {names}. Serwer może działać inaczej niż w źródle.', params: { names: 'cwd' } }] },
      { ...GH, id: 'i2', name: 'two', enabled: false, secretEnv: ['X'] },
      { id: 'i3', name: 'old', transport: 'http', enabled: false, scope: {}, skipped: true, notes: [{ key: 'Tego serwera nie można przenieść: unimux obsługuje serwery stdio oraz HTTP z pełnym adresem.' }] },
    ];
    api.importPreview.mockImplementationOnce(async () => found);
    await open();
    await click('mcp-server-import');
    await click('mcp-import-codex');
    const text = find('dialog-mcp-import').textContent;
    expect(text).toContain('Nie przeniesiono: cwd.');
    expect(text).toContain('Tego serwera nie można przenieść');
    expect(text).toContain('Zmienną sekretną X ma już serwer one');
    expect(find<HTMLButtonElement>('mcp-import-pick-i3').disabled).toBe(true);
    await click('mcp-import-add');
    expect(servers()!.map((d) => [d.name, 'notes' in d])).toEqual([['one', false], ['two', false]]);
  });

  it('offers only the profiles whose cells get the servers, and keeps a saved one to take off', async () => {
    const cells = [['c', 'claude'], ['x', 'codex'], ['g', 'gemini'], ['o', 'opencode'], ['s', 'shell']].map(([id, cli]) => ({ id, name: id, cli, args: '' }));
    await open([{ ...GH, scope: { profiles: ['o'] } }]);
    await act(async () => store.update((s: any) => ({ ...s, profiles: cells })));
    await click('mcp-server-open-s1');
    const offered = [...document.querySelectorAll<HTMLElement>('[data-testid^="mcp-scope-profiles-"]')].map((el) => el.dataset.testid);
    expect(offered).toEqual(['mcp-scope-profiles-c', 'mcp-scope-profiles-x', 'mcp-scope-profiles-o']);
    expect(find('dialog-mcp-server').textContent).toContain('W komórkach terminala te serwery dostają tylko Claude Code i Codex.');
  });

  it('offers the agents of the user as a scope before Agent mode was opened', async () => {
    const { loadFeatures } = await import(/* @vite-ignore */ `${base}features`);
    await act(loadFeatures);
    await open([GH]);
    await click('mcp-server-open-s1');
    const offered = [...document.querySelectorAll<HTMLElement>('[data-testid^="mcp-scope-agents-"]')].map((el) => el.dataset.testid);
    expect(offered).toContain('mcp-scope-agents-unimux:reviewer');
    expect(offered.filter((id) => id === 'mcp-scope-agents-builtin:claude')).toHaveLength(1);
  });
});
