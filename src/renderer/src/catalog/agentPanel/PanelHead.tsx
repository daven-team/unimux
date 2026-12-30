/** Whose settings these are: the face, the name, a line about it, and the menu in the corner. */
import type { ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { openMenuAt } from '../../ui/ContextMenu';
import { IconButton } from '../../ui/IconButton';
import type { MenuItem } from '../../ui/types';

export function PanelHead({ face, name, line, state, menu }: { face: ReactNode; name: string; line?: string; /** Where it comes from, or that it is gone. */ state?: string | null; menu?: () => MenuItem[] }) {
  const { tr } = useI18n();
  return (
    <div className="agent-panel__head">
      {face}
      <h3 className="agent-panel__name">{name}</h3>
      {line && <p className="agent-panel__line" title={line}>{line}</p>}
      {state && <span className="agent-panel__state">{state}</span>}
      {menu && <IconButton className="agent-panel__menu" icon="more-horizontal" size="sm" label={tr('Więcej')} aria-haspopup="menu" testId="agent-panel-menu" onClick={(e) => openMenuAt(e.currentTarget, menu())} />}
    </div>
  );
}
