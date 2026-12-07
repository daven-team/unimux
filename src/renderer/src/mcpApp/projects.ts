// 1.2.8 MCP app tools, group `projects` (Task 4): projects and the Projects panel folders through src/shared/state.ts
// (addProject ...), src/shared/projectFolders.ts and actions.ts removeProject (its cells are stopped, its AI records dropped).
// `remove` takes a project out of unimux only (never off the disk) and refuses the caller's own project; `open` shows it.
import { notYet, type GroupHandlers } from './types';

export const projectsActions: GroupHandlers = {
  list: notYet,
  get: notYet,
  create: notYet,
  update: notYet,
  remove: notYet,
  open: notYet,
  folderCreate: notYet,
  folderRename: notYet,
  folderRemove: notYet,
  move: notYet,
};
