/** The one small window that asks for the name of a folder, new or not. It stays open with the reason when the name is refused. */
import { useState } from 'react';
import { create } from 'zustand';
import { FILE_LIMITS, type FileFolder } from '../../../shared/agentFiles';
import type { MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Input } from '../ui/Input';
import { change } from './filesUi';

/** `folder`: the one to rename. `parentId`: where a new one goes. */
interface FolderQuestion { folder?: FileFolder; parentId?: string }
type Asked = FolderQuestion & { answer: (folder: FileFolder | null) => void };

const useAsked = create<{ asked: Asked | null }>(() => ({ asked: null }));

/** The saved folder, or `null` when the user went back. */
export function askFolderName(question: FolderQuestion): Promise<FileFolder | null> {
  return new Promise((resolve) => {
    useAsked.getState().asked?.answer(null);
    useAsked.setState({ asked: { ...question, answer: resolve } });
  });
}

function NameDialog({ asked: { folder, parentId, answer } }: { asked: Asked }) {
  const { tr } = useI18n();
  const [name, setName] = useState(folder?.name ?? '');
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [isSaving, setSaving] = useState(false);
  const close = (saved: FileFolder | null) => {
    useAsked.setState({ asked: null });
    answer(saved);
  };
  const save = async () => {
    if (isSaving) return;
    if (!name.trim()) return setProblem('Wpisz nazwę folderu.');
    setSaving(true);
    let saved: FileFolder | null = null;
    const refusal = await change(async () => {
      const result = await window.mc.agentFiles.saveFolder({ id: folder?.id, name, parentId: folder ? folder.parentId : parentId });
      saved = result.folder ?? null;
      return result;
    });
    setSaving(false);
    if (refusal) setProblem(refusal);
    else close(saved);
  };
  return (
    <Dialog
      open size="sm" title={folder ? tr('Zmień nazwę folderu') : tr('Nowy folder')} onClose={() => close(null)} testId="files-folder-dialog"
      footer={<>
        <Button testId="files-folder-cancel" onClick={() => close(null)}>{tr('Anuluj')}</Button>
        <Button variant="primary" loading={isSaving} testId="files-folder-save" onClick={() => void save()}>{folder ? tr('Zapisz') : tr('Utwórz')}</Button>
      </>}
    >
      <Field label={tr('Nazwa folderu')} error={problem && tr(problem)}>
        <Input
          value={name} autoFocus maxLength={FILE_LIMITS.nameChars} testId="files-folder-name"
          onChange={(text) => { setName(text); setProblem(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void save(); } }}
        />
      </Field>
    </Dialog>
  );
}

export function FolderNameHost() {
  const asked = useAsked((st) => st.asked);
  return asked && <NameDialog key={asked.folder?.id ?? asked.parentId ?? ''} asked={asked} />;
}
