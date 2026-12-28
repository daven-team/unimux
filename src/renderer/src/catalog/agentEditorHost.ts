/** Opens the agent editor from anywhere in the main window. Its code loads on first use, so whoever never opens it never loads it. */
import { createElement, type ComponentType, type ReactNode } from 'react';
import { create } from 'zustand';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { tr } from '../i18n';
import { toast } from '../store';
import type { AgentEditorProps } from './AgentEditor';

/** `agentRef`: the agent to edit. `duplicateOf`: the one a new agent starts as a copy of. A blank one is made on its page (newAgentStore.ts). */
export type AgentEditorOptions = ({ agentRef: string; duplicateOf?: undefined } | { agentRef?: undefined; duplicateOf: string }) & {
  /** The project whose agents are offered and that "Zapisz w projekcie" means. */
  projectId: string;
};

interface Shown {
  Editor: ComponentType<AgentEditorProps>;
  options: AgentEditorOptions;
  /** One per opening: a new one starts afresh. */
  id: number;
}

const useShown = create<{ shown: Shown | null }>(() => ({ shown: null }));
let lastId = 0;

export function openAgentEditor(options: AgentEditorOptions): void {
  const id = ++lastId;
  import('./AgentEditor').then(
    ({ AgentEditor }) => { if (id === lastId) useShown.setState({ shown: { Editor: AgentEditor, options, id } }); },
    () => toast(tr('Nie udało się otworzyć edytora agenta.'), 'error'),
  );
}

/** Shows the open editor; mounted once in the main window. */
export function AgentEditorHost(): ReactNode {
  const shown = useShown((s) => s.shown);
  if (!shown) return null;
  const { Editor, options, id } = shown;
  const onClose = () => useShown.setState((s) => (s.shown?.id === id ? { shown: null } : s));
  return createElement(ErrorBoundary, { key: id, name: 'agent-editor', fallback: () => null, children: createElement(Editor, { ...options, onClose }) });
}
