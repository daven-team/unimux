import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_HOME_ENV, isProviderId, isReservedEnvName, normalizeProviderPrefsMap, providerDisplayName, providerEnabled, updatesByOf } from '../src/shared/providers';
import { normalizeState } from '../src/shared/state';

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
        customProviders: [{ id: 'custom-gw', name: 'Gateway' }, { name: 'no id' }],
        endpoints: [{ id: 'endpoint-local', name: 'Local' }],
        providers: {
          'custom-gw': { binaryPath: '  C:\\tools\\gw.exe\u00a0', env: [{ name: 'GW_KEY', value: 'a' }, { name: 'GW_KEY', value: 'b' }, { name: 'HOME', value: 'x' }] },
          'endpoint-local': {},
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
    expect(normalizeState({ version: 1, projects: [], settings: { providers: 'x' } })!.settings.providers).toBeUndefined();
  });
});
