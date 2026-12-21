import { useState } from 'react';
import { useI18n } from '../i18n';
import { setUi } from '../store';
import { BackgroundLoadHint } from './BackgroundLoadHint';
import { RefreshIcon, useHoldBusy } from '../ui/Spinner';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { formatUpdateBytes, requestUpdateCheck, useUpdateState } from './UpdateBadge';
import { cancelWaitingUpdate, requestUpdateInstall, useUpdateWait } from '../updateGuard';
import './statusBar.css';
import './updater.css';

/** Full-width bottom bar: running version and live update status, with the update action. */
export function StatusBar() {
  const { tr, errorText, language } = useI18n();
  const { update: u, currentVersion } = useUpdateState();
  const [clicked, setClicked] = useState(false);
  // Checking is usually instant, so keep the turning arrow visible long enough to notice.
  const checking = useHoldBusy(u.status === 'checking' || clicked, 800);
  const check = () => { setClicked(true); requestUpdateCheck(); setTimeout(() => setClicked(false), 50); };
  const version = u.version ?? '';
  let currentTitle = '';
  // 1.1.2: the update button first checks what an update would interrupt (updateGuard.ts).
  const install = () => { void requestUpdateInstall(u.status); };
  const waiting = useUpdateWait((st) => st.pending);

  const status = (() => {
    // Waiting for the agents (and the other work) to finish: a click says what for; the X stops waiting.
    if (waiting && ['available', 'downloading', 'ready'].includes(u.status)) {
      return <span data-testid="status-update-wait" className="sb-update-wait">
        <Button variant="ghost" size="sm" testId="status-update-action" className="statusbar-button" data-update-wait onClick={install} title={tr('Kliknij, aby zobaczyć, na co czeka aktualizacja')}>
          <span className="sb-dot" aria-hidden />{tr(waiting.text.key, waiting.text.params)}
        </Button>
        <IconButton icon="close" size="sm" className="statusbar-cancel" data-update-wait-cancel onClick={cancelWaitingUpdate} label={tr('Nie czekaj na aktualizację')} />
      </span>;
    }
    switch (u.status) {
      case 'current': {
        const when = u.checkedAt ? new Date(u.checkedAt).toLocaleTimeString(language) : '';
        const title = when && u.version ? tr('Ostatnie sprawdzenie: {time} · najnowsza wersja: {version}', { time: when, version: u.version }) : tr('Sprawdź aktualizacje');
        currentTitle = `${tr('Masz najnowszą wersję')} · ${title}`;
        return null;
      }
      case 'downloading': {
        const percent = Math.round(Math.min(100, Math.max(0, Number.isFinite(u.percent) ? u.percent! : 0)));
        const progress = <span className="sb-progress">
          {tr('Pobieranie {version}… {percent}%', { version, percent })}
          <span className="sb-track" role="progressbar" aria-label={tr('Pobieranie aktualizacji w tle')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><span style={{ width: `${percent}%` }} /></span>
          <span className="sb-transfer">{formatUpdateBytes(u.transferred)} / {formatUpdateBytes(u.total)} · {formatUpdateBytes(u.bytesPerSecond)}/s</span>
        </span>;
        // The download runs in the background; a click opens the one update window, which finishes the download and installs.
        return u.portable
          ? <span className="sb-item" role="status" title={tr('Pobieranie aktualizacji w tle')}>{progress}</span>
          : <Button variant="ghost" size="sm" testId="status-update-action" className="statusbar-button" onClick={install} title={tr('Kliknij, aby otworzyć okno aktualizacji - zainstaluje się po pobraniu')}>{progress}</Button>;
      }
      case 'ready':
        return <Button variant="ghost" size="sm" testId="status-update-action" className="statusbar-button" onClick={install} title={tr('Aktualizacja potrwa chwilę, rozmowy wznowią się same')}><span className="sb-dot new" aria-hidden />{tr('Wersja {version} gotowa - Zainstaluj', { version })}</Button>;
      case 'available':
        // Without in-app installation (portable build, macOS app that cannot replace itself) only the download page is offered.
        if (!u.portable) return <Button variant="ghost" size="sm" testId="status-update-action" className="statusbar-button" onClick={install} title={tr('Aktualizacja potrwa chwilę, rozmowy wznowią się same')}><span className="sb-dot new" aria-hidden />{tr('Dostępna wersja {version} - Aktualizuj', { version })}</Button>;
        return <Button variant="ghost" size="sm" testId="status-update-action" className="statusbar-button" onClick={() => window.mc.openReleases()} title={u.message ? errorText(u.message) : tr('Otwórz stronę pobierania')}><span className="sb-dot new" aria-hidden />{tr('Nowa wersja {version} · pobierz', { version })}</Button>;
      case 'unavailable':
        return <span data-testid="status-update-muted" className="sb-item sb-muted" role="status">{errorText(u.message ?? '')}</span>;
      case 'installing':
        return <span className="sb-item" role="status"><RefreshIcon spinning />{tr('Instalowanie {version}…', { version })}</span>;
      case 'error': {
        const message = errorText(u.message ?? 'Nie udało się sprawdzić aktualizacji.');
        return <span className="sb-item sb-error" role="alert">
          <Button variant="danger" size="sm" className="statusbar-button" onClick={check}>{tr('Błąd aktualizacji · ponów')}</Button>
          <span className="sb-message" title={message}>{message}</span>
        </span>;
      }
      default:
        return <Button variant="ghost" size="sm" className="statusbar-button" onClick={check}>{tr('Sprawdź aktualizacje')}</Button>;
    }
  })();

  const dot = u.status === 'current' ? 'ok' : ['available', 'ready', 'downloading'].includes(u.status) ? 'new' : u.status === 'error' ? 'err' : '';
  const shown = checking && !['downloading', 'ready', 'available', 'installing', 'error', 'unavailable'].includes(u.status)
    ? <span className="sb-item" role="status"><RefreshIcon spinning />{tr('Sprawdzanie aktualizacji…')}</span>
    : status;
  return (
    <footer data-testid="statusbar" className="statusbar">
      {currentVersion && <Button variant="ghost" size="sm" testId="status-version" className="statusbar-button statusbar-version" onClick={check} title={currentTitle || `${tr('Wersja {version}', { version: currentVersion })} · ${tr('Sprawdź aktualizacje')}`} aria-label={`${tr('Wersja {version}', { version: currentVersion })}. ${tr('Sprawdź aktualizacje')}`}>
        <span className={`sb-dot ${dot}`} aria-hidden />v{currentVersion}
      </Button>}
      {shown}
      <BackgroundLoadHint />
      <span className="statusbar-spacer" />
      <Button variant="ghost" size="sm" icon="changelog" className="statusbar-button" onClick={() => setUi({ modal: { kind: 'changelog' } })} title={tr('Co nowego')}>{tr('Co nowego')}</Button>
    </footer>
  );
}
