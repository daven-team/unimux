import { useLayoutEffect } from 'react';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { cx } from '../ui/cx';
import { cancelWaitingUpdate } from '../updateGuard';
import { useChipNews } from './UpdateBadge';
import { useUpdateOffer, type UpdateOffer } from './updateOffer';
import './updateChip.css';

/** An update that wants something or is under way: left of the search, and gone when there is nothing to say.
 *  The version that runs and what is new in it stand at the bottom (StatusBar.tsx). */
export function UpdateChip() {
  const { offer: chip } = useUpdateOffer();
  const said = chip?.said;
  // Before the paint: the places that answer a look of the user are silent when the chip has told the same.
  useLayoutEffect(() => {
    useChipNews.setState({ news: said ? {} : null });
    return () => useChipNews.setState({ news: null });
  }, [said]);
  return <>
    <span className="sr-only" role="status">{said}</span>
    {chip && <Chip {...chip} isWaiting={chip.icon === 'clock'} />}
  </>;
}

function Chip({ text, icon, tone, isBusy, onClick, action, detail, isWaiting }: UpdateOffer & { isWaiting: boolean }) {
  const { tr } = useI18n();
  return (
    <span className={cx('update-chip no-drag', isWaiting && 'is-waiting', tone === 'accent' && 'update-chip--accent', tone === 'danger' && 'update-chip--danger')} data-testid={isWaiting ? 'status-update-wait' : 'update-chip'}>
      <Button variant="ghost" size="sm" icon={icon} loading={isBusy} keepsFocus disabled={!onClick} className="update-chip__button" testId="status-update-action"
        aria-label={action ? `${text}. ${action}` : text} title={[text, detail, action].filter(Boolean).join('\n')} data-update-wait={isWaiting ? '' : undefined} onClick={onClick}>
        {text}
      </Button>
      {isWaiting && <IconButton icon="close" size="sm" className="update-chip__cancel" data-update-wait-cancel onClick={cancelWaitingUpdate} label={tr('Nie czekaj na aktualizację')} />}
    </span>
  );
}
