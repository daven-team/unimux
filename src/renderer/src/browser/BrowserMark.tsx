// The small signs that an agent has a browser: on the tab of the chat in front, and in the list on the row of its chat.
import { useI18n } from '../i18n';
import { StatusMark } from '../components/StatusMark';
import { useRightPanel } from '../shell/rightPanelStore';
import { Icon } from '../ui/Icon';
import { useBrowserInUse, useBrowserView } from './browserStore';
import './browserMark.css';

/** On the icon of the tab. */
export function BrowserBadge() {
  const { tr } = useI18n();
  const view = useBrowserView(useRightPanel((st) => st.chatId) ?? '');
  if (view?.holder !== 'agent' && view?.holder !== 'asked') return null;
  return <span className="browser-badge"><StatusMark kind={view.holder === 'asked' ? 'ask' : 'working'} label={tr('Agent używa przeglądarki')} /></span>;
}

/** On the row of a chat, or of an agent for all of its chats. */
export function BrowserMark({ threads }: { threads: readonly { id: string }[] }) {
  const { tr } = useI18n();
  if (!useBrowserInUse(threads.map(({ id }) => id))) return null;
  const label = tr('Agent używa przeglądarki');
  return <span className="browser-mark" role="img" aria-label={label} title={label} data-testid="browser-mark"><Icon name="globe" size={12} /></span>;
}
