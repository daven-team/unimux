import { describe, expect, it } from 'vitest';
import { AGENT_PRESETS, commandPreview, hasFlag, presetsFor, toggleFlag } from '../src/shared/agentPresets';

describe('agent presets', () => {
  it('switches an option on and off without touching the rest', () => {
    const on = toggleFlag('--verbose', 'claude', '--dangerously-skip-permissions', true);
    expect(on).toBe('--verbose --dangerously-skip-permissions');
    expect(hasFlag(on, '--dangerously-skip-permissions')).toBe(true);
    expect(toggleFlag(on, 'claude', '--dangerously-skip-permissions', false)).toBe('--verbose');
  });
  it('does not match a flag inside another word', () => {
    expect(hasFlag('--yolo-extra', '--yolo')).toBe(false);
    expect(hasFlag('a --yolo b', '--yolo')).toBe(true);
  });
  it('keeps grouped options exclusive', () => {
    const opus = toggleFlag('', 'claude', '--model opus', true);
    expect(toggleFlag(opus, 'claude', '--model sonnet', true)).toBe('--model sonnet');
  });
  it('shows the command a cell starts with', () => {
    expect(commandPreview('codex', ' --yolo ')).toBe('codex --yolo');
    expect(commandPreview('claude', '')).toBe('claude');
    expect(commandPreview('shell', '--x')).toBe('');
  });
  it('offers the verified switches of the providers and none for the rest', () => {
    expect(presetsFor('gemini').map((p) => [p.flag, p.risky])).toEqual([['--yolo', true]]);
    expect(presetsFor('qwen').map((p) => p.flag)).toEqual(['--yolo']);
    expect(presetsFor('copilot').map((p) => p.flag)).toEqual(['--allow-all-tools']);
    expect(presetsFor('opencode')).toEqual([]);
    expect(presetsFor('future-cli')).toEqual([]);
    expect(presetsFor('constructor')).toEqual([]);
    expect(presetsFor('shell')).toEqual([]);
    expect(AGENT_PRESETS.gemini?.[0]?.hint).toBe(AGENT_PRESETS.claude?.[0]?.hint);
    expect(toggleFlag('--debug', 'gemini', '--yolo', true)).toBe('--debug --yolo');
  });
  it('previews a provider with its command name', () => {
    expect(commandPreview('mistral', ' --x ')).toBe('vibe --x');
    expect(commandPreview('gemini', '')).toBe('gemini');
    expect(commandPreview('future-cli', '--y')).toBe('future-cli --y');
  });
});
