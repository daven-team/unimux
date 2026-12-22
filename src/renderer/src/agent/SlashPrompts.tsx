/** The prompts of the Library over a composer that starts with "/": its field keeps the focus, and what follows "/" narrows them. */
import { useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { foldText } from '../../../shared/noteTools';
import { libraryItems, visibleLibrary, type LibraryFields } from '../../../shared/library';
import { useI18n } from '../i18n';
import { getS } from '../store';
import { usePortalHost } from '../ui/layers';
import { Menu } from '../ui/Menu';

/** The prompts a project can use whose name holds `query`, in the order of the Library. */
export function slashPrompts(projectId: string, query: string): LibraryFields[] {
  const { snippets } = getS();
  const wanted = foldText(query.trim());
  return visibleLibrary(libraryItems({ snippets, notes: [] }), { query: '', filter: 'prompts', sort: 'manual', projectId })
    .filter(({ name }) => foldText(name).includes(wanted));
}

interface SlashPromptsProps {
  prompts: readonly LibraryFields[];
  anchor: HTMLElement;
  /** The element around the menu, for the composer to move the focus in. */
  ref: RefObject<HTMLDivElement | null>;
  onPick: (prompt: LibraryFields) => void;
  /** Esc or a press elsewhere. */
  onClose: () => void;
  /** A letter in the menu: it belongs to the field. */
  onType: () => void;
}

export function SlashPrompts({ prompts, anchor, ref, onPick, onClose, onType }: SlashPromptsProps) {
  const { tr } = useI18n();
  const host = usePortalHost();
  const [focused, setFocused] = useState(false);
  // A shorter list is placed again, right above the composer.
  const rect = useMemo(() => anchor.getBoundingClientRect(), [anchor, prompts.length]);

  useEffect(() => {
    const onPress = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', onPress, true);
    return () => window.removeEventListener('pointerdown', onPress, true);
  });

  function onKeyDownCapture(e: KeyboardEvent): void {
    if (e.ctrlKey || e.altKey || e.metaKey || e.key === ' ' || e.key.length > 1 && e.key !== 'Backspace') return;
    e.stopPropagation();
    onType();
  }

  return host && createPortal(
    <div ref={ref} onKeyDownCapture={onKeyDownCapture} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
      <Menu
        items={[
          { header: tr('Prompty') },
          ...prompts.map((prompt) => ({
            id: prompt.id, label: prompt.name.trim() || tr('Prompt bez nazwy'), testId: `chat-prompt-${prompt.id}`, onSelect: () => onPick(prompt),
          })),
        ]}
        ariaLabel={tr('Prompty')}
        anchor={rect}
        placement="top-start"
        autoFocus="none"
        demoStates={focused ? undefined : { [prompts[0].id]: 'hover' }}
        onClose={onClose}
        testId="chat-prompts"
      />
    </div>,
    host,
  );
}
