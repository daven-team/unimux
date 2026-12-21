import { describe, expect, it } from 'vitest';

// A renderer module: loaded by path like the other renderer modules the tests use (tsconfig.node.json does not list it).
const sectionsPath = '../src/renderer/src/settingsSections';
const { SETTINGS_SECTIONS, SETTINGS_SECTION_IDS } = (await import(sectionsPath)) as {
  SETTINGS_SECTIONS: readonly string[];
  SETTINGS_SECTION_IDS: Record<string, string>;
};

const CONTRACT_IDS = ['general', 'appearance', 'terminal', 'alerts', 'providers', 'agents', 'agentMode', 'skills', 'mcpServers', 'dashboard', 'schedule', 'usage', 'shortcuts', 'ssh'];

describe('settings section test ids', () => {
  it('give every section of today a unique contract id', () => {
    const ids = SETTINGS_SECTIONS.map((s) => SETTINGS_SECTION_IDS[s]);
    expect(ids).toEqual(['general', 'terminal', 'alerts', 'providers', 'agents', 'shortcuts', 'ssh']);
    expect(ids.every((id) => CONTRACT_IDS.includes(id))).toBe(true);
  });
});
