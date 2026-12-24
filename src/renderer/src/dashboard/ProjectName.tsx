// The project of a card or page; shown only while the dashboard has cards and pages of more than one.
import type { Card, Page } from '../../../shared/dashboard';
import type { AppState } from '../../../shared/types';
import { useI18n } from '../i18n';
import { Icon } from '../ui/Icon';

/** The names by project id; none while everything is of one project. A removed project has no name. */
export function projectNames(items: readonly (Card | Page)[], projects: AppState['projects']): ReadonlyMap<string, string> {
  const ids = new Set(items.flatMap((item) => item.projectId ?? []));
  return new Map(ids.size > 1 ? projects.filter((p) => ids.has(p.id)).map((p) => [p.id, p.name]) : []);
}

export function ProjectName({ name }: { name: string }) {
  const { tr } = useI18n();
  return (
    <span className="dash-project" title={tr('Projekt: {name}', { name })}>
      <Icon name="folder" size={12} />
      <span className="dash-project-name">{name}</span>
    </span>
  );
}
