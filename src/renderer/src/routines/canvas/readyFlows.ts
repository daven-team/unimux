/** The ready flows of the gallery, for the menu of a new automation and for an empty canvas. */
import type { Language } from '../../../../shared/languages';
import type { Workflow } from '../../../../shared/workflows';
import { freeTitle } from '../../catalog/agentForm';
import type { tr as translator } from '../../i18n';

export interface ReadyFlow { id: string; title: string; draft: Workflow }

/** They load on demand; without them there are none. `names`: those that are taken. */
export const readyFlows = (tr: typeof translator, language: Language, agentRef: string, names: readonly string[], projectId: string): Promise<ReadyFlow[]> =>
  Promise.all([import('../../starterGallery/content'), import('../../starterGallery/drafts')]).then(([{ STARTER_WORKFLOWS }, { workflowDraft }]) => (
    STARTER_WORKFLOWS.map((item) => {
      const title = tr(item.title);
      return { id: item.id, title, draft: workflowDraft(item, language, agentRef, freeTitle(title, names), projectId) };
    })
  ), () => []);
