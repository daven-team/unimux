// Loads the code of what is opened with one click before the click, so the first opening is as fast as the second one
// (components/lazyPart.ts). One part at a time, in idle moments, once the app stands; a failed one loads when it is opened.
import { warm, type Loader } from '../components/lazyPart';
import { NewsDialog } from '../components/Modals';
import { AgentListLazy, SIDEBAR_PANELS } from '../panelRegistry';
import { SETTINGS_PAGES, SETTINGS_SECTIONS } from '../settings/registry';
import { loadSettingsPage } from '../settings/SettingsScreen';
import { useStore } from '../store';
import { whenFirstShown } from '../windowShown';
import { loadAgentMain, loadNewAgent } from './AgentWorkspace';
import { getAppMode } from './appModeActions';
import { RIGHT_TABS } from './rightRegistry';

/** The terminals of the start come first. */
const START_MS = 3000;
/** With agents that never stop writing there is no idle moment: a part then loads after so long. */
const IDLE_MS = 3000;

type Step = () => Promise<void>;
const of = (load: Loader | undefined): Step[] => (load ? [() => warm(load)] : []);

/** Agent mode, the Dashboard and the usage: who works in the CLI alone never loads them (scripts/verify-cli-only-chunks.mjs). */
const AGENT_PAGES = new Set(['usage', 'dashboard', 'skills', 'workflows']);
const pages = (isAgent: boolean): Step[] => SIDEBAR_PANELS.flatMap(({ id, view }) => (view && AGENT_PAGES.has(id) === isAgent ? [view.warm] : []));

const common = (): Step[] => [
  ...of(loadSettingsPage),
  ...SETTINGS_SECTIONS.map(({ component }) => component.warm),
  ...Object.values(SETTINGS_PAGES).map(({ component }) => component.warm),
  ...Object.entries(RIGHT_TABS).flatMap(([tab, { load }]) => (tab === 'agent' ? [] : of(load))),
  ...pages(false),
  NewsDialog.warm,
];
const ofAgentMode = (): Step[] => [...of(loadAgentMain), AgentListLazy.warm, ...of(RIGHT_TABS.agent.load), ...of(loadNewAgent), ...pages(true)];

let queue = Promise.resolve();
const idle = () => new Promise<void>((resolve) => { requestIdleCallback(() => resolve(), { timeout: IDLE_MS }); });
function warmInTurn(steps: Step[]): void {
  for (const step of steps) queue = queue.then(idle).then(step);
}

/** The pointer is on the switch of the modes. */
export function warmAgentMode(): void {
  void warm(loadAgentMain);
  void AgentListLazy.warm();
}

let isStarted = false;
/** Called when the app is drawn. */
export function warmParts(): void {
  if (isStarted) return;
  isStarted = true;
  whenFirstShown(() => window.setTimeout(() => {
    warmInTurn(common());
    let hasAgentMode = false;
    const follow = () => {
      if (hasAgentMode || getAppMode() !== 'agent') return;
      hasAgentMode = true;
      warmInTurn(ofAgentMode());
    };
    follow();
    useStore.subscribe(follow);
  }, START_MS));
}
