// test/settings-registry.test.ts
import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer's lazy .tsx section components.
const registryPath = '../src/renderer/src/settings/registry';
const { SETTINGS_SECTIONS, SETTINGS_SECTION_ORDER } = (await import(/* @vite-ignore */ registryPath)) as {
  SETTINGS_SECTIONS: Array<{ id: string; rows: Array<{ id: string }> }>;
  SETTINGS_SECTION_ORDER: readonly string[];
};

// The files that render a section's rows (the SSH section renders the status bar and command hint rows from their own files).
const FILES: Record<string, string[]> = {
  general: ['src/renderer/src/settings/sections/GeneralSection.tsx'], terminal: ['src/renderer/src/settings/sections/TerminalSection.tsx'],
  appearance: ['src/renderer/src/settings/sections/AppearanceSection.tsx'],
  agents: ['src/renderer/src/settings/sections/AgentsSection.tsx', 'src/renderer/src/agent/TrustedFoldersRow.tsx'], alerts: ['src/renderer/src/components/AlertsSettings.tsx'],
  providers: ['src/renderer/src/providers/ProvidersSection.tsx', 'src/renderer/src/components/AccountsSettings.tsx'],
  usage: ['src/renderer/src/settings/sections/UsageSection.tsx'],
  agentMode: ['src/renderer/src/settings/sections/AgentModeSection.tsx', 'src/renderer/src/routines/SpawnCapsRows.tsx', 'src/renderer/src/agent/MediaSpaceRow.tsx'],
  skills: ['src/renderer/src/settings/sections/SkillsSection.tsx'],
  mcpServers: ['src/renderer/src/catalog/McpServersPage.tsx'],
  dashboard: ['src/renderer/src/settings/sections/DashboardSection.tsx'],
  schedule: ['src/renderer/src/settings/sections/ScheduleSection.tsx'],
  ssh: ['src/renderer/src/components/ssh/SshSettings.tsx', 'src/renderer/src/components/ssh/SshBarSettings.tsx', 'src/renderer/src/components/ssh/SshAutocompleteSettings.tsx'],
};

describe('settings registry', () => {
  it('has unique ids in the nav order and at least one row each', () => {
    const ids = SETTINGS_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of SETTINGS_SECTIONS) {
      expect(SETTINGS_SECTION_ORDER, s.id).toContain(s.id);
      expect(s.rows.length, s.id).toBeGreaterThan(0);
      expect(new Set(s.rows.map((r) => r.id)).size, s.id).toBe(s.rows.length);
    }
    expect(ids).toEqual(expect.arrayContaining(['general', 'appearance', 'terminal', 'alerts', 'providers', 'agents', 'shortcuts', 'ssh']));
  });
  it('every row in a section file is declared and every declared row is rendered', () => {
    for (const [id, files] of Object.entries(FILES)) {
      const used: string[] = [];
      for (const file of files) {
        const source = readFileSync(file, 'utf8');
        expect(source.match(/<SettingRow(?![^>]*rowId=)/g), `${file}: SettingRow without rowId`).toBeNull();
        used.push(...[...source.matchAll(/(?:rowId=["{']+|settingsRow\('|data-settings-row="providers\.)([\w.-]+)/g)].map((m) => m[1]));
      }
      const declared = SETTINGS_SECTIONS.find((s) => s.id === id)!.rows.map((r) => r.id).sort();
      expect(used.sort(), id).toEqual(declared);
    }
  });
  it('no deep link uses a section index any more', () => {
    for (const file of ['src/renderer/src/components/UsageAutoSwitch.tsx', 'src/renderer/src/store.ts']) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/settingsSectionIndex|index: number; focus/);
    }
  });
});
