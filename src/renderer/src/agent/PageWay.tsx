/** In the head of a chat that is open on the page of all threads: the way back to the page. */
import { useI18n } from '../i18n';
import { useFrame } from '../shell/rightPanelStore';
import { setUi } from '../store';
import { IconButton } from '../ui/IconButton';
import type { HeadStep } from '../ui/WorkHead';

export const leavePageThread = (): void => setUi({ pageThread: null });

/** Where the chat stands in the place of the page: the first step of its path. */
export function usePageStep(): HeadStep[] {
  const { tr } = useI18n();
  return useFrame((frame) => frame.pageChat) === 'only' ? [{ label: tr('Wątki'), stays: true, testId: 'page-thread-back', onClick: leavePageThread }] : [];
}

/** Beside the page it is closed. */
export function PageWay() {
  const { tr } = useI18n();
  return useFrame((frame) => frame.pageChat) === 'beside'
    && <IconButton icon="close" label={tr('Zamknij wątek')} testId="page-thread-close" onClick={leavePageThread} />;
}
