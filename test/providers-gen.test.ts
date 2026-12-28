import { describe, expect, it } from 'vitest';
import { BUILTIN_PROVIDER_IDS, PROVIDER_REGISTRY, PROVIDER_SIGN_IN, isBuiltinProviderId } from '../src/shared/providers.gen';
import { isFreeModelId, worksWithoutAccount } from '../src/shared/providers';

describe('generated provider registry', () => {
  it('lists every builtin in registry order', () => {
    expect(BUILTIN_PROVIDER_IDS).toEqual(['claude', 'codex', 'opencode', 'cursor', 'grok', 'gemini', 'antigravity', 'copilot', 'cline', 'kimi', 'mistral', 'devin', 'pi', 'qwen', 'goose']);
    expect(PROVIDER_REGISTRY.map((p) => p.id)).toEqual(BUILTIN_PROVIDER_IDS);
  });
  it('carries the UI fields and hides internal notes', () => {
    const cursor = PROVIDER_REGISTRY.find((p) => p.id === 'cursor')!;
    expect(cursor.cliName).toBe('cursor-agent');
    expect(cursor.agentTransport).toBe('acp');
    expect(cursor.hasCliMode).toBe(true);
    expect(cursor.defaultEnabled).toBe(false);
    expect(JSON.stringify(PROVIDER_REGISTRY)).not.toContain('"notes"');
    expect(PROVIDER_REGISTRY.find((p) => p.id === 'claude')!.signIn).toEqual(['external']);
  });
  it('lists the sign-in methods in registry order', () => {
    for (const p of PROVIDER_REGISTRY) expect(PROVIDER_SIGN_IN[p.id].map((m) => m.kind)).toEqual(p.signIn);
    expect(PROVIDER_SIGN_IN.gemini).toEqual([
      { kind: 'terminal', command: 'gemini', hint: '/auth', keyEnv: null },
      { kind: 'apiKey', command: null, hint: null, keyEnv: 'GEMINI_API_KEY' },
    ]);
    expect(PROVIDER_SIGN_IN.claude).toEqual([{ kind: 'external', command: null, hint: 'accounts', keyEnv: null }]);
  });
  it('tells who works without an account, and a free model by its id', () => {
    expect(BUILTIN_PROVIDER_IDS.filter(worksWithoutAccount)).toEqual(['opencode']);
    expect(['opencode/big-pickle', 'opencode/x-free', 'opencode/-free', 'opencode/x', 'openrouter/x-free'].map(isFreeModelId)).toEqual([true, true, false, false, false]);
  });
  it('recognises builtin ids only', () => {
    expect(isBuiltinProviderId('goose')).toBe(true);
    expect(isBuiltinProviderId('custom-x')).toBe(false);
    expect(isBuiltinProviderId(3)).toBe(false);
  });
});
