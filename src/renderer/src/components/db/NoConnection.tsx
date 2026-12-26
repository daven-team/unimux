import { useState } from 'react';
import { useI18n } from '../../i18n';
import { Button, Icon } from '../../ui';
import './db.css';

/** No connection and nothing of before: one sentence in the middle, and the way to try again. */
export function NoConnection({ name, error, onRetry }: { name: string; error: string; onRetry: () => void }) {
  const { tr } = useI18n();
  const [isOpen, setOpen] = useState(false);
  return (
    <div className="db-middle" role="alert" data-testid="db-field-error">
      <Icon name="danger" size={20} className="is-danger" />
      <h2>{tr('Nie udało się połączyć z {name}', { name })}</h2>
      <Button variant="primary" data-action="retry" onClick={onRetry}>{tr('Spróbuj ponownie')}</Button>
      <Button variant="ghost" icon={isOpen ? 'chevron-down' : 'chevron-right'} aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>{tr('Szczegóły')}</Button>
      {isOpen && <p className="db-middle__details">{error}</p>}
    </div>
  );
}
