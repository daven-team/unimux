// What an update asks of the user or does right now, in one short text: the chip in the title bar and "Co nowego" show the same.
import { useEffect, useState } from 'react';
import type { MessageKey, MessageParams } from '../../../shared/i18n';
import type { UpdateState } from '../../../shared/types';
import { awaitedAgents } from '../../../shared/updateWait';
import { useI18n } from '../i18n';
import type { IconName } from '../ui/icons/registry';
import { useHoldBusy } from '../ui/Spinner';
import { requestUpdateInstall, useUpdateWait, type PendingUpdate } from '../updateGuard';
import { CHECK_SHOWN_MS, isUpToDate, requestUpdateCheck, useUpdateState } from './UpdateBadge';

const NAMES_SHOWN = 4;

/** The version whose update failed, until something else is known: a check says `checking`, and its failure may name no version. */
function useFailedVersion({ status, version }: UpdateState): string | null {
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (status === 'error') { if (version) setFailed(version); } else if (status !== 'checking') setFailed(null);
  }, [status, version]);
  return status === 'error' ? version ?? failed : status === 'checking' ? failed : null;
}

export interface UpdateOffer {
  text: string;
  icon: IconName;
  /** `accent`: there is something to install. */
  tone?: 'accent' | 'danger';
  isBusy?: boolean;
  onClick?: () => void;
  /** What a click does, where the text does not say it: in the tooltip and in the accessible name. */
  action?: string;
  /** More for the tooltip. */
  detail?: string;
  /** For a screen reader, when it comes. */
  said?: string;
}

interface Sources {
  update: UpdateState;
  pending: PendingUpdate | null;
  failedVersion: string | null;
  isChecking: boolean;
  tr(key: MessageKey, params?: MessageParams): string;
  errorText(message: string): string;
}

/** What there is to say about an update; `null`: nothing the user could do or wait for. */
function offerOf({ update, pending, failedVersion, isChecking, tr, errorText }: Sources): UpdateOffer | null {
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
      text: tr('Aktualizuj'), icon: 'download', tone: 'accent', detail: reason ?? version, said: found,
      // Without an installation in the app (the portable build, a macOS app that cannot replace itself).
      ...(portable ? { onClick: () => window.mc.openReleases(), action: tr('Otwórz stronę pobierania') } : { onClick: install }),
    };
    // It only tells: an installation closes the app, so it starts with a button that says so.
    case 'downloading': return { text: tr('Pobieram {percent}%', { percent: Math.round(Math.min(100, Math.max(0, Number.isFinite(update.percent) ? update.percent! : 0))) }), icon: 'download', detail: version, said: found };
    case 'ready': return { text: tr('Zainstaluj'), icon: 'download', tone: 'accent', detail: version, onClick: install, said: tr('Wersja {version} jest gotowa do instalacji', { version }) };
    case 'installing': { const text = tr('Instalowanie {version}…', { version }); return { text, icon: 'download', isBusy: true, said: text }; }
    // A look that failed (no network) names no version: Settings say so, there is nothing to install.
    case 'error': {
      if (failedVersion === null) return null;
      const text = tr('Błąd aktualizacji');
      return { text, icon: 'warning', tone: 'danger', detail: reason ?? failedVersion, onClick: requestUpdateCheck, action: tr('Spróbuj ponownie'), said: reason ? `${text}: ${reason}` : text };
    }
    default: return null;
  }
}

/** The update that waits, loads or failed, and the version that runs. */
export function useUpdateOffer(): { offer: UpdateOffer | null; update: UpdateState; currentVersion: string } {
  const { tr, errorText } = useI18n();
  const { update, currentVersion } = useUpdateState();
  const pending = useUpdateWait((st) => st.pending);
  const failedVersion = useFailedVersion(update);
  const isChecking = useHoldBusy(update.status === 'checking' && failedVersion !== null, CHECK_SHOWN_MS);
  return { offer: offerOf({ update, pending, failedVersion, isChecking, tr, errorText }), update, currentVersion };
}

export interface UpdateAnswer { text: string; reason?: string }

/** What the user hears after their own look for updates. `isOnChip`: the chip in the title bar shows the failed update with its reason and the way to try again. */
export function answerOf(update: UpdateState, currentVersion: string, isOnChip: boolean, { tr, errorText }: ReturnType<typeof useI18n>): UpdateAnswer {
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
