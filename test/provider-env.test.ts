import { describe, expect, it } from 'vitest';
import { applyEnvPreset, ENV_PRESETS, envNameError, envPresetsFor } from '../src/shared/providerEnv';
import { isAbsoluteProgramPath, isEndpointUrl, newOwnProviderId, normalizeDefaultProvider, normalizeEndpoints, normalizeProviderPrefsMap, type CustomProvider, type EndpointProvider } from '../src/shared/providers';
import { defaultState, removeOwnProvider, saveOwnProvider, updateProviderPrefs, updateSettings } from '../src/shared/state';

describe('provider env editor rules', () => {
  it('adds preset rows without overwriting', () => {
    const rows = applyEnvPreset([{ name: 'ANTHROPIC_BASE_URL', value: 'https://mine', secret: false }], 'anthropicGateway');
    expect(rows).toEqual([
      { name: 'ANTHROPIC_BASE_URL', value: 'https://mine', secret: false },
      { name: 'ANTHROPIC_AUTH_TOKEN', value: '', secret: true },
      { name: 'ANTHROPIC_API_KEY', value: '', secret: false },
    ]);
  });
  it('refuses bad, reserved and duplicate names', () => {
    expect(envNameError('1X', 'gemini', [])).toBe('Nieprawidłowa nazwa zmiennej');
    expect(envNameError('PATH', 'gemini', [])).toBe('Tej zmiennej nie można ustawić');
    expect(envNameError('CODEX_HOME', 'codex', [])).toBe('Tej zmiennej nie można ustawić');
    expect(envNameError('FOO', 'gemini', ['FOO'])).toBe('Ta zmienna już jest na liście');
    expect(envNameError('foo', 'gemini', ['FOO'])).toBe('Ta zmienna już jest na liście');
    expect(envNameError('FOO', 'gemini', [])).toBeNull();
  });
  it('never changes the preset rows it hands out and offers the gateways a provider can use', () => {
    const rows = applyEnvPreset([], 'openaiGateway');
    rows[0].value = 'https://changed';
    expect(ENV_PRESETS.find((p) => p.id === 'openaiGateway')!.rows[0].value).toBe('');
    const ids = (id: string) => envPresetsFor(id).map((p) => p.id);
    expect([ids('claude'), ids('codex'), ids('gemini'), ids('endpoint-a')]).toEqual([['anthropicGateway'], ['openaiGateway'], ['anthropicGateway', 'openaiGateway'], []]);
  });
});

describe('provider detail rules', () => {
  it('takes only absolute program paths of the platform', () => {
    for (const path of ['C:\\tools\\gemini.cmd', '\\\\server\\share\\gemini.exe']) expect(isAbsoluteProgramPath(path, 'win32'), path).toBe(true);
    for (const path of ['gemini', 'tools\\gemini.cmd', 'C:gemini', '/usr/bin/gemini']) expect(isAbsoluteProgramPath(path, 'win32'), path).toBe(false);
    expect(isAbsoluteProgramPath('/opt/homebrew/bin/gemini', 'darwin')).toBe(true);
    expect(isAbsoluteProgramPath('C:\\gemini.cmd', 'darwin')).toBe(false);
  });
  it('makes a free id from the name', () => {
    expect(newOwnProviderId('custom-', 'Żółty CLI (test)', [])).toBe('custom-zolty-cli-test');
    expect(newOwnProviderId('endpoint-', 'Local', ['endpoint-local', 'endpoint-local-2'])).toBe('endpoint-local-3');
    expect(newOwnProviderId('custom-', '日本', [])).toBe('custom-1');
    const long = newOwnProviderId('custom-', 'a'.repeat(60), [`custom-${'a'.repeat(40)}`]);
    expect(long).toBe(`custom-${'a'.repeat(38)}-2`);
  });
  it('makes ids of long names that the settings keep', () => {
    for (const prefix of ['custom-', 'endpoint-'] as const) {
      const first = newOwnProviderId(prefix, 'a'.repeat(80), []);
      const second = newOwnProviderId(prefix, 'a'.repeat(80), [first]);
      expect(second).not.toBe(first);
      for (const id of [first, second]) {
        expect(normalizeProviderPrefsMap({ [id]: { enabled: false } }, [{ id }])).toEqual({ [id]: { enabled: false } });
        expect(normalizeDefaultProvider(id)).toBe(id);
      }
    }
    const id = newOwnProviderId('endpoint-', 'a'.repeat(80), []);
    expect(normalizeEndpoints([{ id, name: 'A', baseUrl: 'https://x/v1', api: 'openai', model: 'm', secretEnv: [] }])!.map((e) => e.id)).toEqual([id]);
  });
  it('takes http and https endpoint addresses', () => {
    expect([isEndpointUrl('http://127.0.0.1:8080/v1'), isEndpointUrl('https://gw.example/v1')]).toEqual([true, true]);
    expect([isEndpointUrl('ftp://x'), isEndpointUrl('gw.example'), isEndpointUrl('')]).toEqual([false, false, false]);
  });
});

describe('provider settings edits', () => {
  const custom: CustomProvider = { id: 'custom-gw', name: 'GW', command: 'gw', args: [], env: [], mode: 'cli' };
  const endpoint: EndpointProvider = { id: 'endpoint-a', name: 'A', baseUrl: 'https://x/v1', api: 'openai', model: 'm', runsIn: 'opencode', secretEnv: ['K'] };

  it('merges prefs and drops the fields set to undefined', () => {
    const s = updateProviderPrefs(defaultState('win32'), 'gemini', { defaultModel: 'm1', updatesBy: 'cli' });
    expect(updateProviderPrefs(s, 'gemini', { defaultModel: undefined }).settings.providers!.gemini).toEqual({ updatesBy: 'cli' });
    expect(s.settings.providers!.gemini).toEqual({ defaultModel: 'm1', updatesBy: 'cli' });
  });
  it('adds an own provider with a cell profile and replaces it on an edit', () => {
    let s = saveOwnProvider(defaultState('win32'), custom);
    expect(s.settings.customProviders).toEqual([custom]);
    expect(s.profiles.filter((p) => p.cli === 'custom-gw').map((p) => p.name)).toEqual(['GW']);
    s = saveOwnProvider(s, { ...custom, command: 'gw2' });
    expect(s.settings.customProviders!.map((c) => c.command)).toEqual(['gw2']);
    expect(saveOwnProvider(s, endpoint).settings.endpoints).toEqual([endpoint]);
    const agentOnly = saveOwnProvider(defaultState('win32'), { ...custom, mode: 'acp' });
    expect(agentOnly.profiles.some((p) => p.cli === 'custom-gw')).toBe(false);
  });
  it('removes an own provider with its settings and its place as the default', () => {
    let s = saveOwnProvider(saveOwnProvider(defaultState('win32'), custom), endpoint);
    s = updateProviderPrefs(updateSettings(s, { defaultProvider: 'custom-gw' }), 'custom-gw', { updatesBy: 'cli' });
    const next = removeOwnProvider(s, 'custom-gw').settings;
    expect([next.customProviders, next.endpoints]).toEqual([[], [endpoint]]);
    expect(next.providers).not.toHaveProperty('custom-gw');
    expect('defaultProvider' in next).toBe(false);
  });
});
