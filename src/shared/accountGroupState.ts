/** 1.3.1: what a group of accounts (accountGroups.ts) looks like now: which account works, and which ones come next. Pure. */
import { groupById, groupKeys, ruleOf, type AccountGroup } from './accountGroups';
import { accountKey, emptyAutoSwitchMemory, mainCard, rankCandidates, type AutoSwitchSettings } from './autoSwitch';
import type { AgentModeSettings } from './chat';
import type { ProviderUsage } from './usage';

/** The accounts of the group that can take over now, first the one that would: like `plan_in_group` of unimux-accounts. */
export function groupCandidates(cards: ProviderUsage[], group: AccountGroup, settings: AutoSwitchSettings, nowMs: number): ProviderUsage[] {
  const usable = rankCandidates(cards, group.provider, { ...settings, target: {}, primary: {}, strategy: undefined }, emptyAutoSwitchMemory(), nowMs, { ignoreLeft: true });
  const regular = usable.filter((card) => group.accounts.includes(accountKey(card)));
  if (ruleOf(group) === 'order') regular.sort((a, b) => group.accounts.indexOf(accountKey(a)) - group.accounts.indexOf(accountKey(b)));
  return [...regular, ...usable.filter((card) => accountKey(card) === group.reserve)];
}

/** Whether the account in use is one of the group. */
export const isGroupInUse = (cards: ProviderUsage[], group: AccountGroup): boolean => {
  const main = mainCard(cards, group.provider);
  return !!main && groupKeys(group).includes(accountKey(main));
};

/** The group of a cell or a chat: its own, else the one of its agent, else the default one; like account_groups.rs of the app. */
export function groupOfWork(
  settings: { accountSwitch: AutoSwitchSettings; agentMode?: AgentModeSettings },
  provider: string, own: string | undefined, agentRef: string | undefined,
): AccountGroup | undefined {
  if (provider !== 'claude' && provider !== 'codex') return undefined;
  const find = (id: string | undefined) => groupById(settings.accountSwitch, provider, id);
  return find(own ?? (agentRef ? settings.agentMode?.agents?.[agentRef]?.accountGroup : undefined)) ?? find(settings.accountSwitch.group?.[provider]);
}
