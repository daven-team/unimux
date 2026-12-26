import { useEffect, useState } from 'react';
import type { UpdateState } from '../../../shared/types';
import { useI18n } from '../i18n';
import { setUi } from '../store';
import { Button } from '../ui/Button';
import { Clip } from '../ui/Clip';
import { cx } from '../ui/cx';
import { useHoldBusy } from '../ui/Spinner';
import { requestUpdateCheck, useUpdateState } from './UpdateBadge';
import './statusBar.css';

/** A check is often over at once: the user should see that there was one. */
const CHECK_SHOWN_MS = 800;
const ANSWER_SHOWN_MS = 6000;

/** What the user hears after their own look for updates. */
function answerOf({ status, version = '', message = '' }: UpdateState, { tr, errorText }: ReturnType<typeof useI18n>): { text: string; reason?: string } {
  switch (status) {
    case 'current': return { text: tr('Masz najnowszą wersję') };
    case 'available': case 'downloading': case 'ready': return { text: tr('Jest nowa wersja {version}', { version }) };
    // With a version the look went well, and the download that followed it did not.
    case 'error': return { text: version ? tr('Błąd aktualizacji') : tr('Nie udało się sprawdzić aktualizacji.'), reason: errorText(message) || undefined };
    case 'unavailable': return { text: errorText(message) };
    default: return { text: '' };
  }
}

/** The bar at the bottom of the main window: the version that runs (a click looks for updates) and what is new in it. */
export function StatusBar() {
  const i18n = useI18n();
  const { tr } = i18n;
  const { update, currentVersion } = useUpdateState();
  const [isAsking, setAsking] = useState(false);
  const [isAnswered, setAnswered] = useState(false);
  const [isNewest, setNewest] = useState(false);
  const isBusy = useHoldBusy(isAsking, CHECK_SHOWN_MS);
  const isShown = isAnswered && !isBusy;
  // Not the status `checking`: with an update on offer already, a look changes nothing in the state.
  const check = async (): Promise<void> => {
    setAnswered(false);
    setAsking(true);
    await requestUpdateCheck();
    setAsking(false);
    setAnswered(true);
  };
  useEffect(() => {
    if (!isShown) return undefined;
    const timer = setTimeout(() => setAnswered(false), ANSWER_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [isShown]);
  // The dot keeps its colour while the app looks in the background.
  useEffect(() => { if (update.status !== 'checking') setNewest(update.status === 'current'); }, [update.status]);
  const answer = isShown ? answerOf(update, i18n) : { text: '' };
  const hints = [isNewest && tr('Masz najnowszą wersję'), tr('Sprawdź aktualizacje')].filter(Boolean);
  return (
    <footer className="statusbar" data-testid="statusbar" data-keeps-clear="">
      {currentVersion && (
        <Button variant="ghost" size="sm" testId="status-version" className="statusbar-version" loading={isBusy} keepsFocus onClick={() => void check()}
          aria-label={[`v${currentVersion}`, ...hints].join('. ')} title={hints.join('\n')}>
          {!isBusy && <span className={cx('statusbar-dot', isNewest && 'is-ok')} aria-hidden="true" />}v{currentVersion}
        </Button>
      )}
      <span role="status" className="statusbar-answer" data-testid="status-answer" title={answer.reason}><Clip>{answer.text}</Clip></span>
      <Button variant="ghost" size="sm" icon="changelog" testId="status-news" onClick={() => setUi({ modal: { kind: 'changelog' } })}>{tr('Co nowego')}</Button>
    </footer>
  );
}
