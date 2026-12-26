/** The ready prompts, over the Library (a lazy chunk): to read, and to take into it. */
import { useState } from 'react';
import type { Language } from '../../../shared/languages';
import { freeTitle } from '../catalog/agentForm';
import { tr as trNow, useI18n } from '../i18n';
import { addPrompt, openLibraryItem } from '../library/libraryUi';
import { getS, useStore } from '../store';
import { Button } from '../ui';
import { STARTER_PROMPTS } from './content';
import { addedPrompt } from './drafts';
import { closeShelf } from './openGallery';
import { PreviewFrame, type PreviewProps } from './PreviewFrame';
import { ShelfDialog } from './ShelfDialog';
import type { StarterPrompt } from './types';

/** Puts it into the Library for every project, in the language of the app. */
function take(item: StarterPrompt, language: Language): void {
  addPrompt(freeTitle(trNow(item.title), getS().snippets.map(({ name }) => name)), item.texts[language]);
}

function PromptPreview({ item, projectId, onClose, onOpen }: PreviewProps<StarterPrompt> & { onOpen: (id: string) => void }) {
  const { tr, language } = useI18n();
  const snippets = useStore((st) => st.s.snippets);
  const added = addedPrompt(item, snippets, projectId);
  const text = item.texts[language];
  return (
    <PreviewFrame
      item={item}
      onClose={onClose}
      added={added ? `${tr('Biblioteka')}: ${added.name}` : null}
      actions={added
        ? <Button variant="primary" testId="gallery-edit" onClick={() => onOpen(added.id)}>{tr('Pokaż w bibliotece')}</Button>
        : <Button variant="primary" testId="gallery-add" onClick={() => take(item, language)}>{tr('Dodaj')}</Button>}
      facts={[
        { label: 'Uprawnienia', value: tr('To tylko tekst. Nic się nie dzieje, dopóki go nie wyślesz.') },
        ...(added ? [] : [{ label: 'Miejsce' as const, value: `${tr('Biblioteka')}: ${tr('Wszystkie projekty')}` }]),
      ]}
      textTitle="Prompt"
      text={<p className="starter-preview__plain">{text}</p>}
    />
  );
}

export default function PromptShelf() {
  const { tr, language } = useI18n();
  const snippets = useStore((st) => st.s.snippets);
  const projectId = useStore((st) => st.s.activeProjectId);
  const [shown, setShown] = useState<StarterPrompt | null>(null);
  const close = () => closeShelf('prompts');
  return (
    <>
      <ShelfDialog
        title={tr('Gotowe prompty')}
        items={STARTER_PROMPTS}
        isAdded={(item) => addedPrompt(item, snippets, projectId) !== undefined}
        onShow={setShown}
        onAdd={(item) => take(item, language)}
        onClose={close}
      />
      {shown && (
        <PromptPreview
          item={shown}
          projectId={projectId}
          onClose={() => setShown(null)}
          onOpen={(id) => {
            close();
            openLibraryItem(id);
          }}
        />
      )}
    </>
  );
}
