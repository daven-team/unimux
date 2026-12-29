/** What the pages of the file of an agent share. */
import { useEffect, type KeyboardEvent, type ReactNode } from 'react';
import type { AgentEntry } from '../../../../shared/catalog';
import { dropTyped, saveTyped, type AgentFile, type TypedField } from '../agentFile';
import type { AgentForm } from '../agentForm';

export interface FilePageProps {
  agentRef: string;
  file: AgentFile;
  form: AgentForm;
  entry: AgentEntry;
  notice: ReactNode;
  onBack: () => void;
}

/** The keys of a field that saves by itself: Enter does it at once, Escape puts back what was there. */
export function fieldKeys(save: () => void, drop: () => boolean): (e: KeyboardEvent<HTMLElement>) => void {
  return (e) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape' && drop()) {
      // The next one leaves the page.
      e.preventDefault();
      e.stopPropagation();
    }
  };
}

/** What was typed goes into the file once the field is left, also when it goes away with the chat. */
export function useTypedField(agentRef: string, field: TypedField): { onBlur: () => void; onKeyDown: (e: KeyboardEvent<HTMLElement>) => void } {
  useEffect(() => () => void saveTyped(agentRef, field), [agentRef, field]);
  const save = () => void saveTyped(agentRef, field);
  return { onBlur: save, onKeyDown: fieldKeys(save, () => dropTyped(agentRef, field)) };
}
