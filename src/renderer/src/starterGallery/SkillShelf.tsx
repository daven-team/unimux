/** The ready skills the user does not have yet, under their own ones. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { skillRefSlug, type SkillEntry } from '../../../shared/skills';
import { settingsSearchMatches } from '../../../shared/settingsSearch';
import { sayFailedCopies, saySkillError } from '../catalog/skillActions';
import { useI18n } from '../i18n';
import { PanelList } from '../ui/Panel';
import { freeAgentName } from './drafts';
import { addSkill } from './galleryActions';
import { SkillPreview } from './SkillPreview';
import { StarterRow } from './StarterRow';
import type { StarterSkill } from './types';

interface SkillShelfProps {
  items: readonly StarterSkill[];
  skills: readonly SkillEntry[];
  query: string;
  projectId: string | null;
  onEdit: (skillRef: string) => void;
}

/**
 * The shelf, and what stands beside it wherever the page puts it: with the first skill it moves from the empty page under the
 * list, and what was being added or read stays. `shelf` is `null` when nothing on it matches.
 */
export function useSkillShelf({ items, skills, query, projectId, onEdit }: SkillShelfProps): { shelf: ReactNode; beside: ReactNode } {
  const { tr } = useI18n();
  const heading = useId();
  const [shown, setShown] = useState<{ item: StarterSkill; at: number } | null>(null);
  /** Each row saves on its own; the app writes them one by one. */
  const [adding, setAdding] = useState<readonly string[]>([]);
  const [added, setAdded] = useState<{ item: StarterSkill; at: number; skillRef: string } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const found = items.filter((item) => settingsSearchMatches(`${tr(item.title)} ${tr(item.about)}`, query));
  const isGone = added !== null && !items.includes(added.item);

  // The row that was added has left with its button: the next one takes the focus, after the last one the skill itself.
  useEffect(() => {
    if (!added || !isGone || shown || document.activeElement !== document.body) return;
    const left = list.current?.querySelectorAll<HTMLElement>('[data-testid^="starter-add-"]:not(:disabled)') ?? [];
    const next = left[Math.min(added.at, left.length - 1)] ?? document.querySelector<HTMLElement>(`[data-testid="skill-row-${skillRefSlug(added.skillRef)}"]`);
    next?.focus();
  }, [added, isGone, shown]);

  async function add(item: StarterSkill): Promise<void> {
    const at = found.indexOf(item);
    setAdding((now) => [...now, item.id]);
    const result = await addSkill(item, freeAgentName(item.id, skills.filter(({ scope }) => scope === 'user').map(({ name }) => name)), null);
    setAdding((now) => now.filter((id) => id !== item.id));
    if (result.ok) note(item, at, result.entry);
    else saySkillError(result.code);
  }

  function note(item: StarterSkill, at: number, entry: SkillEntry): void {
    setAdded({ item, at, skillRef: entry.skillRef });
    sayFailedCopies(entry);
  }

  const shelf = found.length > 0 ? (
    <section className="starter-shelf" aria-labelledby={heading} data-testid="skills-ready">
      <h2 id={heading} className="starter-shelf__title">{tr('Gotowe umiejętności')}</h2>
      <PanelList ref={list} ariaLabel={tr('Gotowe umiejętności')} className="starter-list">
        {found.map((item, at) => (
          <StarterRow
            key={item.id}
            item={item}
            isBusy={adding.includes(item.id)}
            onShow={() => setShown({ item, at })}
            onAdd={() => void add(item)}
          />
        ))}
      </PanelList>
    </section>
  ) : null;
  const beside = (
    <>
      <span className="sr-only" role="status">{isGone && !shown && tr('Dodano umiejętność: {name}', { name: tr(added.item.title) })}</span>
      {shown && <SkillPreview item={shown.item} skills={skills} projectId={projectId} onAdded={(entry) => note(shown.item, shown.at, entry)} onClose={() => setShown(null)} onEdit={onEdit} />}
    </>
  );
  return { shelf, beside };
}
