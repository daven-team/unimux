/** Settings > Tryb Agent: how much the pictures and files of the chats take, and the button that deletes them. */
import { useEffect, useState } from 'react';
import type { MediaUsage } from '../../../shared/chatMedia';
import { formatBytes } from '../../../shared/monitor';
import { SettingRow } from '../components/SettingRow';
import { useI18n } from '../i18n';
import { Button } from '../ui';
import { deleteMedia, mediaUsage, waitingText } from './mediaSpace';

export function MediaSpaceRow() {
  const { tr } = useI18n();
  /** `undefined` until it is counted. */
  const [usage, setUsage] = useState<MediaUsage | null | undefined>(undefined);

  useEffect(() => {
    let isShown = true;
    void mediaUsage().then((counted) => { if (isShown) setUsage(counted); });
    return () => { isShown = false; };
  }, []);

  async function remove(): Promise<void> {
    await deleteMedia();
    setUsage(await mediaUsage());
  }

  return (
    <SettingRow
      rowId="mediaSpace"
      title={tr('Obrazy i pliki czatów')}
      htmlFor="settings-agent-mode-mediaSpace"
      hint={<>
        <div>{tr('unimux trzyma kopie obrazów i plików z czatów. Gdy jest ich za dużo, najstarsze obrazy z pracy i odpowiedzi agentów znikają same. To, co dodajesz lub co agent Ci przekazał, zostaje.')}</div>
        {!!usage?.waitingBytes && <div data-testid="media-space-waiting">{waitingText(usage)}</div>}
        {!!usage?.lostBytes && <div data-testid="media-space-lost">{tr('Dodatkowe {size} należy do czatów, których brakuje na uszkodzonej liście. Te pliki zostają.', { size: formatBytes(usage.lostBytes) })}</div>}
        {usage === null && <div role="alert">{tr('Nie udało się sprawdzić, ile miejsca zajmują obrazy i pliki.')}</div>}
      </>}
    >
      {usage && <span id="settings-agent-mode-mediaSpace-size" className="media-space-size" data-testid="media-space-size">{formatBytes(usage.bytes)}</span>}
      <Button
        id="settings-agent-mode-mediaSpace"
        testId="media-space-delete"
        aria-label={tr('Usuń obrazy i pliki czatów')}
        aria-describedby={usage ? 'settings-agent-mode-mediaSpace-size' : undefined}
        onClick={() => void remove()}
      >
        {tr('Usuń')}
      </Button>
    </SettingRow>
  );
}
