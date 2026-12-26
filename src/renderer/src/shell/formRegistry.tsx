// The forms of new things by kind (shell/formStore.ts): the title of the tab and the form itself. A form reads its kind and
// what it starts with from `NewFormContext`, tells `setFormDirty` about unsaved edits and calls `dropForm` once it saved.
import { createContext, type ComponentType } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import type { NewFormKind } from '../../../shared/rightPanel';
import type { NewForm } from './formStore';

export { openNewForm } from './formStore';

export const NewFormContext = createContext<NewForm | null>(null);

export interface FormEntry {
  title: MessageKey;
  load?: () => Promise<{ default: ComponentType }>;
  /** It has the whole of the work and its own column (DetailForm); its name stands on its tab only. */
  isWhole?: true;
}

export const NEW_FORMS: Record<NewFormKind, FormEntry> = {
  dbConnection: { title: 'Nowe połączenie', load: () => import('../components/db/NewDbConnection'), isWhole: true },
  sshHost: { title: 'Nowy host' },
  sshKey: { title: 'Nowy klucz' },
  sshIdentity: { title: 'Nowa tożsamość' },
};
