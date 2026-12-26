// The plus in the head of the "Bazy danych" panel. Apart from the panel, whose code comes only when it is opened.
import { useI18n } from '../../i18n';
import { openNewForm } from '../../shell/formStore';
import { IconButton } from '../../ui';

export function DbPanelActions() {
  const { tr } = useI18n();
  return <IconButton icon="plus" size="sm" label={tr('Nowe połączenie')} testId="db-new-connection" data-action="new-connection" onClick={() => openNewForm('dbConnection')} />;
}
