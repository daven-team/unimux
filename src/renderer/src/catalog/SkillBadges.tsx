/** Who reads a skill, and whether it is turned off: the same marks on the page and in Settings. */
import { providerDisplayName } from '../../../shared/providers';
import type { SkillEntry } from '../../../shared/skills';
import type { MessageKey } from '../../../shared/i18n';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Badge } from '../ui/Badge';
import { badgesOf, type SkillBadge } from './skillsView';
import './SkillsPage.css';

const STATES: Record<Exclude<SkillBadge['state'], 'reads' | 'missing'>, MessageKey> = { modified: 'zmieniona lokalnie', kept: 'zachowana lokalnie' };

export function SkillReaders({ skill }: { skill: SkillEntry }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  // The page says which copies are missing under the marks, where they can be made.
  const badges = badgesOf(skill).filter(({ state }) => state !== 'missing');
  if (badges.length === 0) return null;
  return (
    <span className="catalog-skill__readers">
      <span className="catalog-skill__readers-label">{tr('czytany przez')}</span>
      {badges.map(({ provider, state }) => {
        const name = providerDisplayName(provider, settings);
        if (state === 'reads' || state === 'missing') return <Badge key={provider} provider={provider}>{name}</Badge>;
        return <Badge key={provider} tone={state === 'modified' ? 'warning' : 'neutral'}>{`${name}: ${tr(STATES[state])}`}</Badge>;
      })}
    </span>
  );
}

export function SkillName({ skill }: { skill: SkillEntry }) {
  const { tr } = useI18n();
  return (
    <span className="catalog-skill__name">
      <span className="catalog-skill__name-text">{skill.name}</span>
      {!skill.enabled && <Badge>{tr('wyłączona')}</Badge>}
    </span>
  );
}
