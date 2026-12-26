import { useEffect, useState } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { compareVersions } from '../../../shared/changelog';
import type { UpdateState } from '../../../shared/types';
import { useI18n } from '../i18n';
import { setUi } from '../store';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import type { IconName } from '../ui/icons/registry';
import { cx } from '../ui/cx';
import { cancelWaitingUpdate, requestUpdateInstall, useUpdateWait } from '../updateGuard';
import { requestUpdateCheck, useUpdateState } from './UpdateBadge';
import './updateChip.css';

const SEEN_KEY = 'unimux.seenVersion';

/** Whether this is the first start of a newer version; the next question says no. */
function startsNewVersion(version: string): boolean {
  try {
    const last = localStorage.getItem(SEEN_KEY);
    if (last !== version) localStorage.setItem(SEEN_KEY, version);
    return last !== null && compareVersions(version, last) > 0;
  } catch { return false; /* no storage: nothing to compare with */ }
}

interface ChipView {
  label: MessageKey;
  icon: IconName;
  tone?: 'update-chip--accent' | 'update-chip--danger';
  isBusy?: true;
  onClick?: () => void;
}

/** What the chip says about an update; `null`: nothing the user could do or wait for. */
function chipOf(update: UpdateState, isWaiting: boolean): ChipView | null {
  const install = (): void => void requestUpdateInstall(update.status);
  if (isWaiting && ['available', 'downloading', 'ready'].includes(update.status)) return { label: 'Zainstaluję, gdy agenci skończą', icon: 'clock', onClick: install };
  switch (update.status) {
    // Without an installation in the app (the portable build, a macOS app that cannot replace itself) it opens the download page.
    case 'available': return { label: 'Aktualizuj', icon: 'download', tone: 'update-chip--accent', onClick: update.portable ? () => window.mc.openReleases() : install };
    // A click opens the update window, which waits for the rest of the download.
    case 'downloading': return { label: 'Pobieram {percent}%', icon: 'download', onClick: update.portable ? undefined : install };
    case 'ready': return { label: 'Zainstaluj', icon: 'download', tone: 'update-chip--accent', onClick: install };
    case 'installing': return { label: 'Instalowanie {version}…', icon: 'download', isBusy: true };
    // A look that failed (no network) names no version: Settings say so, there is nothing to install.
    case 'error': return update.version ? { label: 'Błąd aktualizacji', icon: 'warning', tone: 'update-chip--danger', onClick: requestUpdateCheck } : null;
    default: return null;
  }
}

/** The one place outside Settings that speaks of updates: left of the search, and gone when there is nothing to say. */
export function UpdateChip() {
  const { tr, errorText } = useI18n();
  const { update, currentVersion } = useUpdateState();
  const pending = useUpdateWait((st) => st.pending);
  const [hasNews, setNews] = useState(false);
  useEffect(() => { if (currentVersion && startsNewVersion(currentVersion)) setNews(true); }, [currentVersion]);
  const openNews = (): void => { setNews(false); setUi({ modal: { kind: 'changelog' } }); };
  const chip = chipOf(update, pending !== null) ?? (hasNews ? { label: 'Co nowego', icon: 'changelog', onClick: openNews } satisfies ChipView : null);
  if (!chip) return null;

  const { label, icon, tone, isBusy, onClick } = chip;
  const isWaiting = pending !== null && icon === 'clock';
  const percent = Math.round(Math.min(100, Math.max(0, Number.isFinite(update.percent) ? update.percent! : 0)));
  const text = tr(label, { percent, version: update.version ?? '' });
  const detail = isWaiting ? tr(pending.text.key, pending.text.params) : update.message ? errorText(update.message) : update.version ?? '';
  return (
    <span className={cx('update-chip no-drag', tone)} data-testid={isWaiting ? 'status-update-wait' : 'update-chip'}>
      <Button variant="ghost" size="sm" icon={icon} loading={isBusy} disabled={!onClick} className="update-chip__button" testId={label === 'Co nowego' ? 'update-news' : 'status-update-action'}
        aria-label={text} title={detail ? `${text}\n${detail}` : text} data-update-wait={isWaiting ? '' : undefined} onClick={onClick}>
        {text}
      </Button>
      {isWaiting && <IconButton icon="close" size="sm" className="update-chip__cancel" data-update-wait-cancel onClick={cancelWaitingUpdate} label={tr('Nie czekaj na aktualizację')} />}
    </span>
  );
}
