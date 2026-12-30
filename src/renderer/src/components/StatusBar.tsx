import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { setUi } from '../store';
import { Button } from '../ui/Button';
import { Clip } from '../ui/Clip';
import { cx } from '../ui/cx';
import { useNewsMark } from './news/newsSeen';
import { isUpToDate, useChipNews, useUpdateAsked, useUpdateLook, useUpdateState } from './UpdateBadge';
import { answerOf, type UpdateAnswer } from './updateOffer';
import './statusBar.css';

/** The bar at the bottom of the main window: the version that runs (a click looks for updates) and what is new in it. */
export function StatusBar() {
  const i18n = useI18n();
  const { tr } = i18n;
  const { update, currentVersion } = useUpdateState();
  const { isBusy, isAnswered, isTold, look } = useUpdateLook();
  useUpdateAsked(() => { if (!isBusy) void look(); });
  const isUnread = useNewsMark((st) => st.isUnread);
  const isOnChip = useChipNews((st) => st.news !== null);
  const [known, setKnown] = useState(update);
  // The dot keeps its colour while the app looks in the background.
  useEffect(() => { if (update.status !== 'checking') setKnown(update); }, [update]);
  const { text, reason = '' }: UpdateAnswer = isAnswered ? answerOf(update, currentVersion, isOnChip, i18n) : { text: '' };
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
      <Button variant="ghost" size="xs" icon="changelog" testId="status-news" aria-label={isUnread ? `${tr('Co nowego')}. ${tr('Nieprzeczytane')}` : undefined} onClick={() => setUi({ modal: { kind: 'changelog' } })}>
        {tr('Co nowego')}{isUnread && <span className="statusbar-news" data-testid="status-news-dot" />}
      </Button>
    </footer>
  );
}
