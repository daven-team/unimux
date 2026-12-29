import { useEffect, useState } from 'react';
import type { UpdateState } from '../../../shared/types';
import { useI18n } from '../i18n';
import { setUi } from '../store';
import { Button } from '../ui/Button';
import { Clip } from '../ui/Clip';
import { cx } from '../ui/cx';
import { isUpToDate, useChipNews, useUpdateAsked, useUpdateLook, useUpdateState } from './UpdateBadge';
import './statusBar.css';

interface Answer { text: string; reason?: string }

/** What the user hears after their own look for updates. `isOnChip`: the chip in the title bar shows the failed update with its reason and the way to try again. */
function answerOf(update: UpdateState, currentVersion: string, isOnChip: boolean, { tr, errorText }: ReturnType<typeof useI18n>): Answer {
  const { status, version = '', message = '' } = update;
  switch (status) {
    case 'current': return { text: isUpToDate(update, currentVersion) ? tr('Masz najnowszą wersję') : tr('Jest nowa wersja {version}', { version }) };
    case 'available': case 'downloading': case 'ready': return { text: tr('Jest nowa wersja {version}', { version }) };
    // With a version the look went well, and the download that followed it did not.
    case 'error': return isOnChip ? { text: '' } : { text: version ? tr('Błąd aktualizacji') : tr('Nie udało się sprawdzić aktualizacji.'), reason: errorText(message) };
    case 'unavailable': return { text: errorText(message) };
    default: return { text: '' };
  }
}

/** The bar at the bottom of the main window: the version that runs (a click looks for updates) and what is new in it. */
export function StatusBar() {
  const i18n = useI18n();
  const { tr } = i18n;
  const { update, currentVersion } = useUpdateState();
  const { isBusy, isAnswered, isTold, look } = useUpdateLook();
  useUpdateAsked(() => { if (!isBusy) void look(); });
  const isOnChip = useChipNews((st) => st.news !== null);
  const [known, setKnown] = useState(update);
  // The dot keeps its colour while the app looks in the background.
  useEffect(() => { if (update.status !== 'checking') setKnown(update); }, [update]);
  const { text, reason = '' }: Answer = isAnswered ? answerOf(update, currentVersion, isOnChip, i18n) : { text: '' };
  const hints = [known.status === 'current' && answerOf(known, currentVersion, isOnChip, i18n).text, tr('Sprawdź aktualizacje')].filter(Boolean);
  return (
    <footer className="statusbar" data-testid="statusbar" data-keeps-clear="">
      {currentVersion && (
        <Button variant="ghost" size="xs" testId="status-version" className="statusbar-version" loading={isBusy} keepsFocus onClick={() => void look()}
          aria-label={[`v${currentVersion}`, ...hints].join('. ')} title={hints.join('\n')}>
          {!isBusy && <span className={cx('statusbar-dot', isUpToDate(known, currentVersion) && 'is-ok')} aria-hidden="true" />}v{currentVersion}
        </Button>
      )}
      {/* An empty title, never none: the tooltip host has the old one aside while the pointer is here, and would give it back (Tooltip.tsx). */}
      <span className="statusbar-answer" data-testid="status-answer" title={reason}>
        <span role="status">{!isTold && <Clip>{text}</Clip>}</span>
        {isTold && <span aria-hidden="true"><Clip>{text}</Clip></span>}
      </span>
      <Button variant="ghost" size="xs" icon="changelog" testId="status-news" onClick={() => setUi({ modal: { kind: 'changelog' } })}>{tr('Co nowego')}</Button>
    </footer>
  );
}
