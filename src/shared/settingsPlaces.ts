// Where the sections and rows of Settings are now, by the ids of 1.2.8 and of the earlier builds of 1.3.0: links in the app, in
// scripts and in what agents say still land on the right place. No React here.
import type { LeftoverId } from './settingsLeftovers';

export type SettingsSectionId = 'general' | 'appearance' | 'chat' | 'voice' | 'alerts' | 'shortcuts' | 'providers' | 'behaviour' | 'terminal' | 'advanced';

/** The sections that are gone: their rows stand in others. */
export type OldSettingsSectionId = 'agents' | 'agentMode' | 'skills' | 'mcpServers' | 'dashboard' | 'schedule' | 'usage' | 'ssh' | 'island' | 'dock' | 'control';

export interface SettingsPlace {
  section: SettingsSectionId;
  row?: string;
}

const at = (section: SettingsSectionId, row?: string): SettingsPlace => (row === undefined ? { section } : { section, row });

/** What opens for the name of an old section alone. */
const OLD_SECTIONS: Readonly<Record<OldSettingsSectionId, SettingsPlace>> = {
  agents: at('advanced', 'profiles'),
  agentMode: at('chat'),
  skills: at('advanced', 'skills'),
  mcpServers: at('advanced', 'mcpServers'),
  dashboard: at('advanced', 'scripts'),
  schedule: at('advanced', 'routinesEnabled'),
  usage: at('advanced', 'usage'),
  ssh: at('terminal'),
  island: at('behaviour', 'island'),
  dock: at('behaviour', 'dock'),
  control: at('behaviour', 'control'),
};

/** The rows that work on without a place of their own, by the section they were in. */
const LEFT: Readonly<Record<string, readonly LeftoverId[]>> = {
  appearance: ['cellGap'],
  terminal: ['background-load'],
  alerts: ['alert-focused', 'alert-actions', 'alert-flash', 'taskbar-badge'],
  agents: ['delegation-mode', 'memberWorktrees'],
  agentMode: ['maxLiveSessions', 'idleStopMinutes', 'approvalTimeoutMinutes', 'archiveAfterDays', 'capsPerProject', 'capsMaxDepth', 'capsPerMinute', 'capsPerDay', 'capsPerRequest'],
  ssh: ['ssh-bar', 'cells-with-the-bar-hidden', 'ssh-autocomplete', 'ssh-path-complete'],
};

const OLD_ROWS: Readonly<Record<string, SettingsPlace>> = {
  'general.confirm-close': at('advanced', 'confirm-close'),
  'general.links-opened-without-asking': at('advanced', 'links-opened-without-asking'),
  // In the list of all tabs. The tiles of the rail are pinned on the rail itself.
  'general.strip-scope': at('general'),
  'general.panel-monitor': at('general'),
  'general.panel-waiting': at('general'),
  'general.updates': at('general', 'version'),
  'general.data-folder': at('advanced', 'data-folder'),
  'terminal.scrollback': at('advanced', 'scrollback'),
  'alerts.limit-warnings-and-the-account-switcher': at('providers', 'limits-enabled'),
  'agents.profiles': at('advanced', 'profiles'),
  'agents.agent-tools': at('advanced', 'agent-tools-confirm'),
  'agents.agent-tools-confirm': at('advanced', 'agent-tools-confirm'),
  'agents.agent-sql-ask': at('advanced', 'agent-sql-ask'),
  'agents.delegation-max': at('advanced', 'delegation-max'),
  'agents.trustedFolders': at('advanced', 'trustedFolders'),
  'agentMode.defaultPermission': at('chat', 'defaultPermission'),
  'agentMode.turnSteps': at('chat', 'turnSteps'),
  'agentMode.mediaSpace': at('advanced', 'mediaSpace'),
  'mcpServers.import': at('advanced', 'mcpServers'),
  'dashboard.scriptsPaused': at('advanced', 'scripts'),
  'usage.plans': at('advanced', 'plans'),
  'usage.history': at('advanced', 'usage'),
  'usage.reset': at('advanced', 'reset'),
  'ssh.ssh-vault': at('advanced', 'ssh-vault'),
  'ssh.forget-remembered-key-passphrases': at('terminal', 'forget-remembered-key-passphrases'),
  // In the menu of the bar.
  'ssh.bar-items': at('terminal'),
  'ssh.ssh-restore': at('terminal', 'ssh-restore'),
  'ssh.clear-all-command-history': at('terminal', 'clear-all-command-history'),
};

/** Where a section and a row of it are now; ids that are used today come back as they are. */
export function settingsPlace(section: SettingsSectionId | OldSettingsSectionId, row?: string): SettingsPlace {
  if (row !== undefined) {
    if (LEFT[section]?.some((id) => id === row)) return at('advanced', row);
    // One plan of an account, one host with a history: their list.
    if (section === 'usage' && row.startsWith('plan-')) return at('advanced', 'plans');
    if (section === 'ssh' && row.startsWith('history-')) return at('terminal', 'clear-all-command-history');
    const moved = OLD_ROWS[`${section}.${row}`];
    if (moved) return moved;
  }
  const old = (OLD_SECTIONS as Partial<Record<string, SettingsPlace>>)[section];
  return old ?? at(section as SettingsSectionId, row);
}
