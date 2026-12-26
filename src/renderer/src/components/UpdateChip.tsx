import { useEffect, useLayoutEffect, useState } from 'react';
import type { MessageKey, MessageParams } from '../../../shared/i18n';
import type { UpdateState } from '../../../shared/types';
import { awaitedAgents } from '../../../shared/updateWait';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import type { IconName } from '../ui/icons/registry';
import { useHoldBusy } from '../ui/Spinner';
import { cx } from '../ui/cx';
import { cancelWaitingUpdate, requestUpdateInstall, useUpdateWait, type PendingUpdate } from '../updateGuard';
import { CHECK_SHOWN_MS, requestUpdateCheck, useChipNews, useUpdateState } from './UpdateBadge';
import './updateChip.css';

const NAMES_SHOWN = 4;

/** The version whose update failed, until something else is known: a check says `checking`, and its failure may name no version. */
function useFailedVersion({ status, version }: UpdateState): string | null {
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (status === 'error') { if (version) setFailed(version); } else if (status !== 'checking') setFailed(null);
  }, [status, version]);
  return status === 'error' ? version ?? failed : status === 'checking' ? failed : null;
}

interface ChipView {
  text: string;
  icon: IconName;
  tone?: 'update-chip--accent' | 'update-chip--danger';
  isBusy?: boolean;
  onClick?: () => void;
  /** What a click does, where the text does not say it: in the tooltip and in the accessible name. */
  action?: string;
  /** More for the tooltip. */
  detail?: string;
  /** For a screen reader, when it comes. */
  said?: string;
}

interface ChipSources {
  update: UpdateState;
  pending: PendingUpdate | null;
  failedVersion: string | null;
  isChecking: boolean;
  tr(key: MessageKey, params?: MessageParams): string;
  errorText(message: string): string;
}

/** What the chip says about an update; `null`: nothing the user could do or wait for. */
function chipOf({ update, pending, failedVersion, isChecking, tr, errorText }: ChipSources): ChipView | null {
  const { status, version = '', portable } = update;
  const reason = update.message ? errorText(update.message) : undefined;
  // The download follows at once: with a text of its own it would take the news away before it is heard.
  const found = tr('Dostępna nowa wersja {version}', { version });
  const install = (): void => void requestUpdateInstall(status);
  if (pending && ['available', 'downloading', 'ready'].includes(status)) {
    const agents = awaitedAgents(pending.blockers);
    const more = agents.length - NAMES_SHOWN;
    const text = agents.length > 0 ? tr('Zainstaluję, gdy agenci skończą') : tr(pending.text.key, pending.text.params);
    return { text, icon: 'clock', onClick: install, action: tr('Kliknij, aby zobaczyć, na co czeka aktualizacja'), said: text, detail: [...agents.slice(0, NAMES_SHOWN), ...(more > 0 ? [`+${more}`] : [])].join(', ') };
  }
  if (failedVersion !== null && isChecking) {
    const text = tr('Sprawdzanie aktualizacji…');
    return { text, icon: 'warning', isBusy: true, onClick: requestUpdateCheck, said: text };
  }
  switch (status) {
    case 'available': return {
      text: tr('Aktualizuj'), icon: 'download', tone: 'update-chip--accent', detail: reason ?? version, said: found,
      // Without an installation in the app (the portable build, a macOS app that cannot replace itself).
      ...(portable ? { onClick: () => window.mc.openReleases(), action: tr('Otwórz stronę pobierania') } : { onClick: install }),
    };
    // It only tells: an installation closes the app, so it starts with a button that says so.
    case 'downloading': return { text: tr('Pobieram {percent}%', { percent: Math.round(Math.min(100, Math.max(0, Number.isFinite(update.percent) ? update.percent! : 0))) }), icon: 'download', detail: version, said: found };
    case 'ready': return { text: tr('Zainstaluj'), icon: 'download', tone: 'update-chip--accent', detail: version, onClick: install, said: tr('Wersja {version} jest gotowa do instalacji', { version }) };
    case 'installing': { const text = tr('Instalowanie {version}…', { version }); return { text, icon: 'download', isBusy: true, said: text }; }
    // A look that failed (no network) names no version: Settings say so, there is nothing to install.
    case 'error': {
      if (failedVersion === null) return null;
      const text = tr('Błąd aktualizacji');
      return { text, icon: 'warning', tone: 'update-chip--danger', detail: reason ?? failedVersion, onClick: requestUpdateCheck, action: tr('Spróbuj ponownie'), said: reason ? `${text}: ${reason}` : text };
    }
    default: return null;
  }
}

/** An update that wants something or is under way: left of the search, and gone when there is nothing to say.
 *  The version that runs and what is new in it stand at the bottom (StatusBar.tsx). */
export function UpdateChip() {
  const { tr, errorText } = useI18n();
  const { update } = useUpdateState();
  const pending = useUpdateWait((st) => st.pending);
  const failedVersion = useFailedVersion(update);
  const isHeld = useHoldBusy(update.status === 'checking' && failedVersion !== null, CHECK_SHOWN_MS);
  const chip = chipOf({ update, pending, failedVersion, isChecking: isHeld, tr, errorText });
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

function Chip({ text, icon, tone, isBusy, onClick, action, detail, isWaiting }: ChipView & { isWaiting: boolean }) {
  const { tr } = useI18n();
  return (
    <span className={cx('update-chip no-drag', isWaiting && 'is-waiting', tone)} data-testid={isWaiting ? 'status-update-wait' : 'update-chip'}>
      <Button variant="ghost" size="sm" icon={icon} loading={isBusy} keepsFocus disabled={!onClick} className="update-chip__button" testId="status-update-action"
        aria-label={action ? `${text}. ${action}` : text} title={[text, detail, action].filter(Boolean).join('\n')} data-update-wait={isWaiting ? '' : undefined} onClick={onClick}>
        {text}
      </Button>
      {isWaiting && <IconButton icon="close" size="sm" className="update-chip__cancel" data-update-wait-cancel onClick={cancelWaitingUpdate} label={tr('Nie czekaj na aktualizację')} />}
    </span>
  );
}
