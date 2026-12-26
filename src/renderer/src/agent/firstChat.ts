/** The chat a newcomer lands in. Reached only through `import()`: it brings the chat along. */
import { getAppMode } from '../shell/appModeActions';
import { getS } from '../store';
import { BUILTIN } from './agentDirectory';
import { openDraft, useAgentUi } from './agentUi';
import { focusComposer } from './focusComposer';
import { chatProviders, whyNotReady } from './providerReady';

/** The empty chat of the first agent that can work. Without one the middle asks which agent to use. */
export async function openFirstChat(projectId: string): Promise<void> {
  const able = chatProviders(await window.mc.providers.list()).filter((view) => whyNotReady(view) === null);
  // One that is still looked for may turn out to be missing.
  const first = able.find((view) => view.status !== 'connecting') ?? able[0];
  const { visibleThreadId, draft } = useAgentUi.getState();
  const isTooLate = getAppMode() !== 'agent' || getS().activeProjectId !== projectId || visibleThreadId !== null || draft !== null;
  if (!first || isTooLate) return;
  openDraft(BUILTIN + first.id, projectId);
  requestAnimationFrame(focusComposer);
}
