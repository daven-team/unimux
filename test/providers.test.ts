import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_HOME_ENV, defaultProfileId, isProviderId, isReservedEnvName, normalizeCustomProviders, normalizeDefaultModel, normalizeDefaultProvider, normalizeEndpoints, normalizeProviderPrefsMap, providerDisplayName, providerEnabled, updatesByOf } from '../src/shared/providers';
import { defaultState, normalizeState } from '../src/shared/state';

describe('provider ids and prefs', () => {
  it('accepts builtins and known customs only', () => {
    expect(isProviderId('opencode')).toBe(true);
    expect(isProviderId('custom-gw')).toBe(false);
    expect(isProviderId('custom-gw', [{ id: 'custom-gw' }])).toBe(true);
    expect(isProviderId('shell')).toBe(false);
  });
  it('normalizes the prefs map and drops what it cannot trust', () => {
    const out = normalizeProviderPrefsMap({
      opencode: { enabled: true, updatesBy: 'unimux', defaultModel: 'gpt-5', env: [{ name: 'FOO', value: 'x' }, { name: 'PATH', value: 'evil' }, { name: '1BAD', value: 'y' }], hiddenModels: ['a', 7] },
      'custom-gone': { enabled: true },
      'future-provider': { enabled: false, extra: 1 },
      BAD: { enabled: true },
    }, []);
    expect(out).toEqual({
      opencode: { enabled: true, updatesBy: 'unimux', defaultModel: 'gpt-5', env: [{ name: 'FOO', value: 'x' }], hiddenModels: ['a'] },
      'future-provider': { enabled: false },
    });
  });
  it('keeps a default effort that is safe on a command line', () => {
    const kept = (defaultEffort: unknown) => normalizeProviderPrefsMap({ codex: { defaultEffort } }, [])!.codex.defaultEffort;
    expect(kept('x-high_2')).toBe('x-high_2');
    for (const bad of ['High', '-c', 'a b', '1st', '', 'e'.repeat(33), 7]) expect(kept(bad), String(bad)).toBeUndefined();
  });
  it('lets the chats of a provider begin with the long window of a model, and no cell', () => {
    const kept = (defaultModel: string) => normalizeProviderPrefsMap({ claude: { defaultModel, hiddenModels: ['opus[1m]'] } }, [])!.claude;
    expect(kept('opus[1m]')).toEqual({ defaultModel: 'opus[1m]', hiddenModels: ['opus[1m]'] });
    for (const bad of ['opus[1m]x', '[1m]', 'opus[1 m]', '-c']) expect(kept(bad).defaultModel, bad).toBeUndefined();
    expect(JSON.parse(JSON.stringify(normalizeState({ version: 1, projects: [], settings: { defaultModel: 'opus[1m]' } })!.settings))).not.toHaveProperty('defaultModel');
  });
  it('refuses the account home variable of the provider', () => {
    expect(isReservedEnvName('CLAUDE_CONFIG_DIR', 'claude')).toBe(true);
    expect(isReservedEnvName('path', 'codex')).toBe(true);
    expect(isReservedEnvName('ANTHROPIC_BASE_URL', 'claude')).toBe(false);
  });
  it('knows the account home variable of every provider that has one in registry.json', () => {
    const registry = JSON.parse(readFileSync(new URL('../src-tauri/crates/unimux-providers/registry.json', import.meta.url), 'utf8')) as { providers: { id: string; accountHomeEnv: string | null }[] };
    const fromRegistry = Object.fromEntries(registry.providers.filter((p) => p.accountHomeEnv).map((p) => [p.id, p.accountHomeEnv]));
    expect(ACCOUNT_HOME_ENV).toEqual(fromRegistry);
  });
  it('resolves enabled and updatesBy defaults', () => {
    expect(providerEnabled('claude', undefined, true)).toBe(true);
    expect(providerEnabled('claude', undefined, false)).toBe(false);
    expect(providerEnabled('gemini', undefined, true)).toBe(false);
    expect(providerEnabled('gemini', { enabled: true }, false)).toBe(true);
    expect(updatesByOf('claude', undefined)).toBe('cli');
    expect(updatesByOf('kimi', undefined)).toBe('unimux');
    expect(providerDisplayName('kimi', {})).toBe('Kimi');
    expect(providerDisplayName('custom-gw', { customProviders: [{ id: 'custom-gw', name: 'My gateway' }] })).toBe('My gateway');
  });
  it('keeps_unknown_provider_ids_in_profiles_and_cells', () => {
    const raw = { version: 1, profiles: [{ id: 'p1', name: 'X', cli: 'future-cli', args: '', color: '#123456' }], projects: [], settings: { providers: { 'future-cli': { enabled: true } } } };
    const st = normalizeState(raw)!;
    expect(st.profiles.find((p) => p.id === 'p1')?.cli).toBe('future-cli');
    expect(st.settings.providers?.['future-cli']).toEqual({ enabled: true });
  });
  it('normalizes settings.providers inside the state with the custom ids it knows', () => {
    // One seed of the normalize golden corpus: the Rust twin (normalize::providers) must give the same bytes.
    const raw = {
      version: 1, projects: [],
      settings: {
        customProviders: [{ id: 'custom-gw', name: 'Gateway', command: 'gw' }, { id: 'custom-dropped', name: 'No command' }, { name: 'no id' }],
        endpoints: [{ id: 'endpoint-local', name: 'Local', baseUrl: 'http://127.0.0.1:8080/v1', api: 'openai', model: 'm' }],
        providers: {
          'custom-gw': { binaryPath: '  C:\\tools\\gw.exe\u00a0', env: [{ name: 'GW_KEY', value: 'a' }, { name: 'GW_KEY', value: 'b' }, { name: 'HOME', value: 'x' }] },
          'endpoint-local': {},
          'custom-dropped': { enabled: true },
          'endpoint-gone': { enabled: true },
          claude: { enabled: 'yes', updatesBy: 'later', defaultModel: ' bad ', hiddenModels: ['m1', 'm1', 'm2/x'], env: [{ name: 'claude_config_dir', value: 'y' }] },
          gemini: 5,
          grok: { binaryPath: '   ', updatesBy: 'cli' },
        },
      },
    };
    const st = normalizeState(raw)!;
    expect(st.settings.providers).toEqual({
      'custom-gw': { binaryPath: 'C:\\tools\\gw.exe', env: [{ name: 'GW_KEY', value: 'b' }] },
      'endpoint-local': {},
      claude: { hiddenModels: ['m1', 'm2/x'] },
      grok: { updatesBy: 'cli' },
    });
    // The settings of a dropped custom provider go in the same pass: a second one changes nothing.
    expect(normalizeState(JSON.parse(JSON.stringify(st)))!.settings).toEqual(st.settings);
    expect(normalizeState({ version: 1, projects: [], settings: { providers: 'x' } })!.settings.providers).toBeUndefined();
  });
});

describe('custom providers, endpoints and the default provider', () => {
  it('normalizes custom providers, endpoints and the default provider', () => {
    expect(normalizeCustomProviders([{ id: 'custom-gw', name: ' GW ', command: 'gw', args: ['-x', 3], env: [{ name: 'PATH', value: 'x' }], mode: 'weird' }, { id: 'bad', name: 'x', command: 'y' }]))
      .toEqual([{ id: 'custom-gw', name: 'GW', command: 'gw', args: ['-x'], env: [], mode: 'cli' }]);
    expect(normalizeEndpoints([{ id: 'endpoint-a', name: 'A', baseUrl: 'ftp://x', api: 'openai', model: 'm', runsIn: 'opencode', secretEnv: [] }])).toEqual([]);
    expect(normalizeEndpoints([{ id: 'endpoint-a', name: 'A', baseUrl: 'https://x/v1', api: 'anthropic', model: 'm', runsIn: 'other', secretEnv: ['K'] }]))
      .toEqual([{ id: 'endpoint-a', name: 'A', baseUrl: 'https://x/v1', api: 'anthropic', model: 'm', runsIn: 'opencode', secretEnv: ['K'] }]);
    expect(normalizeDefaultProvider('future-x')).toBe('future-x');
    expect(normalizeDefaultProvider('NOPE')).toBeUndefined();
  });

  it('keeps the first of a repeated id, caps the lists and drops what it cannot trust', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `custom-c${i}`, name: `C${i}`, command: 'c' }));
    expect(normalizeCustomProviders(many)).toHaveLength(50);
    expect(normalizeCustomProviders([
      { id: 'custom-a', name: 'First', command: ' a ', mode: 'both', loginCommand: '  a login ', env: [{ name: 'K', value: '1' }, { name: 'K', value: '2' }] },
      { id: 'custom-a', name: 'Second', command: 'b' },
      { id: 'custom-n', name: '   ', command: 'n' },
      { id: 'custom-c', name: 'C', command: 'c', args: 'x', mode: 'acp', loginCommand: '   ' },
      'custom-z',
    ])).toEqual([
      { id: 'custom-a', name: 'First', command: 'a', args: [], env: [{ name: 'K', value: '2' }], mode: 'both', loginCommand: 'a login' },
      { id: 'custom-c', name: 'C', command: 'c', args: [], env: [], mode: 'acp' },
    ]);
    expect(normalizeCustomProviders('x')).toBeUndefined();
    expect(normalizeEndpoints([
      { id: 'endpoint-k', name: 'K', baseUrl: ' http://127.0.0.1:11434/v1 ', api: 'openai', model: ' qwen3-coder ', secretEnv: ['A', 'A', 'PATH', '1X', 7, 'B'] },
      { id: 'endpoint-k', name: 'Again', baseUrl: 'https://x', api: 'openai', model: 'm', secretEnv: [] },
      { id: 'endpoint-s', name: 'S', baseUrl: 'https://a b', api: 'openai', model: 'm', secretEnv: [] },
      { id: 'endpoint-h', name: 'H', baseUrl: 'https://', api: 'openai', model: 'm', secretEnv: [] },
      { id: 'endpoint-m', name: 'M', baseUrl: 'https://x', api: 'openai', model: 'bad model', secretEnv: [] },
      { id: 'endpoint-p', name: 'P', baseUrl: 'https://x', api: 'gemini', model: 'm' },
    ])).toEqual([
      { id: 'endpoint-k', name: 'K', baseUrl: 'http://127.0.0.1:11434/v1', api: 'openai', model: 'qwen3-coder', runsIn: 'opencode', secretEnv: ['A', 'B'] },
    ]);
    expect(normalizeEndpoints(null)).toBeUndefined();
    expect(normalizeDefaultProvider(7)).toBeUndefined();
    expect(normalizeDefaultModel(' gpt-5 ')).toBe('gpt-5');
    expect(normalizeDefaultModel('bad model')).toBeUndefined();
  });

  it('normalizes the four settings inside the state', () => {
    // One seed of the normalize golden corpus: the Rust twin (normalize::providers) must give the same bytes.
    const raw = {
      version: 1, projects: [],
      settings: {
        defaultProvider: 'custom-gw', defaultModel: '  m1  ',
        customProviders: [{ id: 'custom-gw', name: 'Gateway', command: 'gw', args: ['--fast', null], env: [{ name: 'HOME', value: 'x' }, { name: 'GW_MODE', value: 'a' }], mode: 'both', loginCommand: 'gw login' }, { id: 'custom-gw', name: 'Dup', command: 'x' }],
        endpoints: [{ id: 'endpoint-local', name: ' Local ', baseUrl: 'http://127.0.0.1:8080/v1', api: 'openai', model: 'qwen3-coder', runsIn: 'x', secretEnv: ['LOCAL_KEY'] }, { id: 'endpoint-bad', name: 'Bad', baseUrl: 'file:///x', api: 'openai', model: 'm', secretEnv: [] }],
        providers: { 'custom-gw': { enabled: true }, 'endpoint-local': { enabled: false } },
      },
    };
    const st = normalizeState(raw)!;
    expect(st.settings.defaultProvider).toBe('custom-gw');
    expect(st.settings.defaultModel).toBe('m1');
    expect(st.settings.customProviders).toEqual([{ id: 'custom-gw', name: 'Gateway', command: 'gw', args: ['--fast'], env: [{ name: 'GW_MODE', value: 'a' }], mode: 'both', loginCommand: 'gw login' }]);
    expect(st.settings.endpoints).toEqual([{ id: 'endpoint-local', name: 'Local', baseUrl: 'http://127.0.0.1:8080/v1', api: 'openai', model: 'qwen3-coder', runsIn: 'opencode', secretEnv: ['LOCAL_KEY'] }]);
    const bad = normalizeState({ version: 1, projects: [], settings: { defaultProvider: 'Bad Id', defaultModel: 5, customProviders: {}, endpoints: 'x' } })!;
    expect(JSON.parse(JSON.stringify(bad.settings))).not.toHaveProperty('defaultProvider');
    expect(JSON.parse(JSON.stringify(bad.settings))).not.toHaveProperty('defaultModel');
    expect(JSON.parse(JSON.stringify(bad.settings))).not.toHaveProperty('customProviders');
    expect(JSON.parse(JSON.stringify(bad.settings))).not.toHaveProperty('endpoints');
  });

  it('new grids start with the default provider profile', () => {
    const s = defaultState('win32');
    expect(defaultProfileId({ ...s, settings: { ...s.settings, defaultProvider: 'codex' } })).toBe('codex');
    expect(defaultProfileId({ ...s, settings: { ...s.settings, defaultProvider: 'gemini' } })).toBe(s.settings.lastProfileId);
  });

  it('falls back to the last profile, then the first one', () => {
    const s = defaultState('win32');
    const off = { ...s, settings: { ...s.settings, defaultProvider: 'codex', lastProfileId: 'shell', providers: { codex: { enabled: false } } } };
    expect(defaultProfileId(off)).toBe('shell');
    expect(defaultProfileId({ ...s, settings: { ...s.settings, lastProfileId: 'gone' } })).toBe('claude');
    const gemini = { ...s, profiles: [...s.profiles, { id: 'g1', name: 'Gemini', cli: 'gemini', args: '', color: '#8ab4f8' }], settings: { ...s.settings, defaultProvider: 'gemini', providers: { gemini: { enabled: true } } } };
    expect(defaultProfileId(gemini)).toBe('g1');
    const custom = { ...s, profiles: [...s.profiles, { id: 'c1', name: 'GW', cli: 'custom-gw', args: '', color: '#a1a1aa' }], settings: { ...s.settings, defaultProvider: 'custom-gw' } };
    expect(defaultProfileId(custom)).toBe('c1');
  });
});
