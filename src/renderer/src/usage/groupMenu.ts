/** 1.3.1: the choice of a group of accounts, the same in the menu of a cell, of a chat and in the settings of an agent. */
import { groupById, groupsOf, type AccountGroup } from '../../../shared/accountGroups';
import type { AutoSwitchSettings } from '../../../shared/autoSwitch';
import { agentModeSettingsOf } from '../../../shared/chat';
import type { Settings } from '../../../shared/types';
import type { UsageProvider } from '../../../shared/usage';
import { tr } from '../i18n';
import type { MenuItem } from '../ui/types';
import { canExchange } from './accountMenu';

/** The groups work of this provider can have: none where unimux cannot change its account. */
export function groupChoices(settings: { accountSwitch: AutoSwitchSettings }, provider: string): AccountGroup[] {
  return (provider === 'claude' || provider === 'codex') && canExchange(provider) ? groupsOf(settings.accountSwitch, provider) : [];
}

/** The group of the agent, which holds until the cell or the chat has one of its own. */
export const agentGroup = (settings: Settings, provider: string, agentRef: string | undefined): AccountGroup | undefined =>
  (agentRef ? groupChoices(settings, provider).find((group) => group.id === agentModeSettingsOf(settings).agents?.[agentRef]?.accountGroup) : undefined);

/** What stands for "no group of its own": where the accounts come from then. `ofAgent`: the group of the agent, when it has one. */
export function withoutGroupLabel(settings: { accountSwitch: AutoSwitchSettings }, provider: UsageProvider, ofAgent?: AccountGroup): string {
  const rest = ofAgent ?? groupById(settings.accountSwitch, provider, settings.accountSwitch.group?.[provider]);
  return rest ? tr('Domyślnie: {group}', { group: rest.name }) : tr('Domyślnie: konto w użyciu');
}

export function groupMenu(
  settings: { accountSwitch: AutoSwitchSettings }, provider: string, chosen: string | undefined, testId: string,
  choose: (group: string | undefined) => void, ofAgent?: AccountGroup,
): MenuItem[] {
  const groups = groupChoices(settings, provider);
  if (!groups.length) return [];
  const now = groups.find((group) => group.id === chosen);
  return [{
    id: 'account-group', label: now ? tr('Grupa kont: {group}', { group: now.name }) : tr('Grupa kont'), icon: 'users', testId,
    submenu: [
      { id: 'none', label: withoutGroupLabel(settings, provider as UsageProvider, ofAgent), checked: !now, testId: `${testId}-none`, onSelect: () => choose(undefined) },
      ...groups.map((group): MenuItem => ({ id: group.id, label: group.name, checked: group === now, testId: `${testId}-${group.id}`, onSelect: () => choose(group.id) })),
    ],
  }];
}
