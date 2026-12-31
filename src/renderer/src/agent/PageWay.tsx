/** In the head of a chat that is open on the page of all threads: the way back to the page alone. */
import { useI18n } from '../i18n';
import { useFrame } from '../shell/rightPanelStore';
import { setUi } from '../store';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';

export const leavePageThread = (): void => setUi({ pageThread: null });

export function PageWay() {
  const { tr } = useI18n();
  const place = useFrame((frame) => frame.pageChat);
  if (place === null) return null;
  return place === 'only'
    ? <Button variant="ghost" icon="chevron-left" className="chat-head__parent" testId="page-thread-back" onClick={leavePageThread}>{tr('Wątki')}</Button>
    : <IconButton icon="close" label={tr('Zamknij wątek')} testId="page-thread-close" onClick={leavePageThread} />;
}
