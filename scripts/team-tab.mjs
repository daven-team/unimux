// The tab "Zadania" of the right panel, for the scripts that look at the tasks of the agents. It is there only while the project
// has a task or a message, or once it was opened from the menu.
import { tid } from './testids.mjs';

const q = (selector) => `document.querySelector(${JSON.stringify(selector)})`;

/** An expression to evaluate until it is true: opens the tab, one press at a time. */
export const TEAM_SHOWN = `(() => {
  const panel = ${q(tid('team-panel'))};
  if (panel && !panel.closest('[inert]')) return true;
  const tab = ${q(tid('right-tab-team'))};
  // In Agent mode a press on the icon of the open tab closes the panel.
  if (tab?.getAttribute('aria-selected') !== 'true') (tab ?? ${q(tid('titlebar-right-panel'))})?.click();
  return false;
})()`;

/** An expression that leads from a page (a task, an agent) back to the list; true once the list is there. */
export const TEAM_LIST = `(() => { ${q(tid('team-back'))}?.click(); return !!${q(tid('team-list'))}; })()`;

/** An expression that opens the finished tasks, which wait behind their number while there are open ones. */
export const TEAM_DONE = `(() => { const done = ${q(tid('team-done'))}; if (done?.getAttribute('aria-expanded') === 'false') done.click(); return !!done; })()`;
