/** The instructions over the whole panel. Those of the user are saved by their button; those of a project are read. */
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { LazyTextCodeEditor } from '../../components/LazyTextCodeEditor';
import type { TextCodeEditorApi } from '../../components/TextCodeEditor';
import { useI18n } from '../../i18n';
import { askToDrop } from '../../shell/askToDrop';
import { matchesShortcut } from '../../shortcuts';
import { Button } from '../../ui/Button';
import { dropTyped, saveTyped, typeInto } from '../agentFile';
import { PanelPage } from './PanelPage';

interface InstructionsPageProps {
  agentRef: string;
  /** What the file says. */
  written: string;
  typed: string | undefined;
  /** Not while the file cannot take them. */
  canSave: boolean;
  /** The user opened them now, so the cursor goes there. */
  takesFocus: boolean;
  notice: ReactNode;
  onApi: (editor: TextCodeEditorApi | null) => void;
  onBack: () => void;
}

export function InstructionsPage({ agentRef, written, typed, canSave, takesFocus, notice, onApi, onBack }: InstructionsPageProps) {
  const { tr } = useI18n();
  const [isSaving, setSaving] = useState(false);
  const isTyped = typed !== undefined;

  async function save(): Promise<void> {
    if (isSaving || !isTyped || !canSave) return;
    setSaving(true);
    const isSaved = await saveTyped(agentRef, 'instructions');
    setSaving(false);
    if (isSaved) onBack();
  }

  async function back(): Promise<void> {
    if (isTyped && !await askToDrop()) return;
    dropTyped(agentRef, 'instructions');
    onBack();
  }

  /** Before the editor gets the key: it would begin a new line with it. */
  function onKeyDown(e: KeyboardEvent): void {
    if (!matchesShortcut('modal.save', e.nativeEvent)) return;
    e.preventDefault();
    e.stopPropagation();
    void save();
  }

  return (
    <PanelPage
      title={tr('Instrukcje')} notice={notice} isWhole takesFocus={false} testId="agent-panel-writing" onBack={() => void back()} onKeyDown={onKeyDown}
      foot={<Button variant="primary" loading={isSaving} keepsFocus disabled={!isTyped || !canSave} testId="agent-panel-save" onClick={() => void save()}>{tr('Zapisz')}</Button>}
    >
      <LazyTextCodeEditor value={typed ?? written} language="markdown" autoFocus={takesFocus} ariaLabel={tr('Instrukcje')} onApi={onApi} onKeyDown={onKeyDown} onChange={(text) => typeInto(agentRef, 'instructions', text)} />
    </PanelPage>
  );
}

/** Those of an agent whose file comes with the project. */
export function InstructionsText({ text, onBack }: { text: string; onBack: () => void }) {
  const { tr } = useI18n();
  return (
    <PanelPage title={tr('Instrukcje')} isWhole onBack={onBack}>
      <div className="agent-panel__text ui-scroll-edges ui-scroll-edges--top" role="region" aria-label={tr('Instrukcje')} tabIndex={0}>{text}</div>
    </PanelPage>
  );
}
