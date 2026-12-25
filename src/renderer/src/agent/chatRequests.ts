/** What the command palette asks the agent of a chat for: the words come into the composer, and the user reads and sends them. */
import type { MessageKey } from '../../../shared/i18n';
import type { IconName } from '../ui/icons/registry';

export const REQUESTS: readonly { id: string; label: MessageKey; icon: IconName; text: MessageKey }[] = [
  { id: 'save-skill', label: 'Zapisz jako umiejętność', icon: 'skills', text: 'Zapisz to, co zrobiliśmy, jako umiejętność.' },
  { id: 'make-agent', label: 'Zrób z tego agenta', icon: 'agent', text: 'Zrób z tej rozmowy agenta, który następnym razem zrobi to sam.' },
];
