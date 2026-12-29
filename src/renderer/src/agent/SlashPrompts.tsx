/** The prompts of the Library and the skills of the agent over a composer that starts with "/": its field keeps the focus, and
 *  what follows "/" narrows them. */
import { useEffect, useLayoutEffect, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { foldText } from '../../../shared/noteTools';
import { libraryItems, visibleLibrary } from '../../../shared/library';
import type { SkillEntry } from '../../../shared/skills';
import { skillLabel } from '../catalog/skillTitle';
import { useI18n } from '../i18n';
import { getS } from '../store';
import { usePortalHost } from '../ui/layers';
import { Menu } from '../ui/Menu';
import type { MenuItem } from '../ui/types';

/** One row of the menu. */
export type SlashChoice = { kind: 'prompt' | 'skill'; id: string; name: string; /** What the user calls it, where that is not its name. */ title?: string };

/** The prompts a project can use whose name holds `query`, in the order of the Library. */
export function slashPrompts(projectId: string, query: string): SlashChoice[] {
  const { snippets } = getS();
  const wanted = foldText(query.trim());
  return visibleLibrary(libraryItems({ snippets, notes: [] }), { query: '', filter: 'prompts', sort: 'manual', projectId })
    .filter(({ name }) => foldText(name).includes(wanted))
    .map(({ id, name }) => ({ kind: 'prompt', id, name }));
}

const shownName = ({ name, title = name }: Pick<SlashChoice, 'name' | 'title'>): string => title;
/** By its name or by what the user calls it. */
const begins = ({ name, title = name }: Pick<SlashChoice, 'name' | 'title'>, wanted: string): boolean => [name, title].some((text) => foldText(text).startsWith(wanted));

/** What Enter picks while the focus is in the field: the first row. A skill only by the start of its name, else the text goes to
 *  the agent: "/compact" is its own command, also for a user with a skill "strategic-compact". */
export function enterChoice(choices: readonly SlashChoice[], query: string): SlashChoice | null {
  const [first] = choices;
  return first && (first.kind === 'prompt' || begins(first, foldText(query.trim()))) ? first : null;
}

/** The skills that the CLI of `provider` loads whose name or title holds `query`, first those that begin with it; one of the project goes before one of the user with its name. */
export function slashSkills(skills: readonly SkillEntry[], provider: string, query: string): SlashChoice[] {
  const wanted = foldText(query.trim());
  const usable = skills.filter(({ enabled, readBy }) => enabled && readBy.includes(provider));
  const own = new Set(usable.filter(({ projectId }) => projectId !== null).map(({ name }) => name));
  const isLater = (choice: SlashChoice): number => (begins(choice, wanted) ? 0 : 1);
  return usable
    .filter(({ projectId, name }) => projectId !== null || !own.has(name))
    .map((skill): SlashChoice => ({ kind: 'skill', id: skill.skillRef, name: skill.name, title: skillLabel(skill) }))
    .filter((choice) => [choice.name, shownName(choice)].some((text) => foldText(text).includes(wanted)))
    .sort((a, b) => isLater(a) - isLater(b) || shownName(a).localeCompare(shownName(b)));
}

/** The skills of the user and of the project, read when the menu opens; the ones of before until then, `null` before the first time. */
export function useSlashSkills(projectId: string, isOpen: boolean): readonly SkillEntry[] | null {
  const [skills, setSkills] = useState<readonly SkillEntry[] | null>(null);
  useEffect(() => {
    if (!isOpen) return undefined;
    let isLate = false;
    // Without an answer the prompts are still there.
    const read = () => void window.mc.skills.list(projectId || undefined).then((all) => { if (!isLate) setSkills(all); }, () => { if (!isLate) setSkills((known) => known ?? []); });
    read();
    const off = window.mc.on('skills:changed', read);
    return () => {
      isLate = true;
      off();
    };
  }, [projectId, isOpen]);
  return skills;
}

interface SlashPromptsProps {
  /** The prompts first, as they are drawn. */
  choices: readonly SlashChoice[];
  /** The row that Enter picks from the field. */
  picked: SlashChoice | null;
  anchor: HTMLElement;
  /** The element around the menu, for the composer to move the focus in. */
  ref: RefObject<HTMLDivElement | null>;
  onPick: (choice: SlashChoice) => void;
  /** Esc or a press elsewhere. */
  onClose: () => void;
  /** A letter in the menu: it belongs to the field. Without it the menu has the focus and finds its rows by their letters. */
  onType?: () => void;
}

export function SlashPrompts({ choices, picked, anchor, ref, onPick, onClose, onType }: SlashPromptsProps) {
  const { tr } = useI18n();
  const host = usePortalHost();
  const [focused, setFocused] = useState(false);
  const [rect, setRect] = useState(() => anchor.getBoundingClientRect());
  // Right above the composer, also of a shorter list and in another window size.
  useLayoutEffect(() => {
    const place = () => setRect(anchor.getBoundingClientRect());
    place();
    window.addEventListener('resize', place);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(anchor);
    return () => {
      window.removeEventListener('resize', place);
      observer?.disconnect();
    };
  }, [anchor, choices.length]);

  useEffect(() => {
    const onPress = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', onPress, true);
    return () => window.removeEventListener('pointerdown', onPress, true);
  });

  function onKeyDownCapture(e: KeyboardEvent): void {
    if (!onType || e.ctrlKey || e.altKey || e.metaKey || e.key === ' ' || e.key.length > 1 && e.key !== 'Backspace') return;
    e.stopPropagation();
    onType();
  }

  /** The rows of one kind under their name; nothing when there is none. */
  function group(kind: SlashChoice['kind'], header: string): MenuItem[] {
    const rows = choices.filter((choice) => choice.kind === kind).map((choice) => ({
      id: choice.id, label: shownName(choice).trim() || tr('Prompt bez nazwy'), testId: `chat-${kind}-${choice.id}`, onSelect: () => onPick(choice),
    }));
    return rows.length > 0 ? [{ header }, ...rows] : [];
  }

  return host && createPortal(
    <div ref={ref} onKeyDownCapture={onKeyDownCapture} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
      <Menu
        items={choices.length > 0 ? [...group('prompt', tr('Prompty')), ...group('skill', tr('Umiejętności'))]
          : [{ id: 'none', label: tr('Nie masz jeszcze umiejętności ani promptów'), disabled: true }]}
        ariaLabel={tr('Prompty i umiejętności')}
        anchor={rect}
        placement="top-start"
        autoFocus={onType ? 'none' : 'first'}
        demoStates={focused || !picked ? undefined : { [picked.id]: 'hover' }}
        onClose={onClose}
        testId="chat-prompts"
        className="chat-slash"
      />
    </div>,
    host,
  );
}
