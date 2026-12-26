import type { MessageKey } from './i18n';

/** What a step is called: a message, or the words of the agent when it names its step itself. */
export type StepLabel = { key: MessageKey; params?: Record<string, string> } | { text: string };

/** The longest name or text in the line. */
export const LABEL_CHARS = 80;
