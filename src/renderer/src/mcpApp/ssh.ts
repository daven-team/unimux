// 1.2.8 MCP app tools, group `ssh`, the main window's part (Task 6): hosts and identities through src/shared/ssh.ts
// (validateHostDraft: the same field problems the host form shows) and sshIdentity.ts, and `open` (an SSH cell in a grid,
// shown). Results never carry vault data, only `hasPassword`. Keys, known hosts, test and installKey run in the core.
import { notYet, type GroupHandlers } from './types';

export const sshActions: GroupHandlers = {
  hosts: notYet,
  getHost: notYet,
  addHost: notYet,
  updateHost: notYet,
  removeHost: notYet,
  identities: notYet,
  addIdentity: notYet,
  updateIdentity: notYet,
  removeIdentity: notYet,
  open: notYet,
};
