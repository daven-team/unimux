import { describe, expect, it } from 'vitest';
import { BUILTIN_PROVIDER_IDS, PROVIDER_REGISTRY, isBuiltinProviderId } from '../src/shared/providers.gen';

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
  it('recognises builtin ids only', () => {
    expect(isBuiltinProviderId('goose')).toBe(true);
    expect(isBuiltinProviderId('custom-x')).toBe(false);
    expect(isBuiltinProviderId(3)).toBe(false);
  });
});
