/** Settings > Zaawansowane: how much the pictures and files of the chats take, and the button that deletes them. */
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

  // Nothing there: a word instead of a button that has nothing to do.
  const isNothing = usage?.bytes === 0;

  async function remove(): Promise<void> {
    await deleteMedia();
    setUsage(await mediaUsage());
  }

  return (
    <SettingRow
      rowId="mediaSpace"
      title={tr('Obrazy i pliki czatów')}
      htmlFor="settings-agent-mode-mediaSpace"
      hint={usage === null || usage?.waitingBytes || usage?.lostBytes ? <>
        {!!usage?.waitingBytes && <div data-testid="media-space-waiting">{waitingText(usage)}</div>}
        {!!usage?.lostBytes && <div data-testid="media-space-lost">{tr('Dodatkowe {size} należy do czatów, których brakuje na uszkodzonej liście. Te pliki zostają.', { size: formatBytes(usage.lostBytes) })}</div>}
        {usage === null && <div role="alert">{tr('Nie udało się sprawdzić, ile miejsca zajmują obrazy i pliki.')}</div>}
      </> : undefined}
    >
      {usage && <span id="settings-agent-mode-mediaSpace-size" className="media-space-size" data-testid="media-space-size">{isNothing ? tr('Brak') : formatBytes(usage.bytes)}</span>}
      {!isNothing && <Button
        id="settings-agent-mode-mediaSpace"
        testId="media-space-delete"
        aria-label={tr('Usuń obrazy i pliki czatów')}
        aria-describedby={usage ? 'settings-agent-mode-mediaSpace-size' : undefined}
        onClick={() => void remove()}
      >
        {tr('Usuń')}
      </Button>}
    </SettingRow>
  );
}
