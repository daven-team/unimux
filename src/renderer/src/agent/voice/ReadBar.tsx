/** The bar of an answer that is read aloud: the face, how loud it is, the words that are said now, a pause and a stop. The same pill in
 *  the same places as the one of a conversation, and never both: either one ends the other. */
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { IconButton } from '../../ui/IconButton';
import { AgentAvatar } from '../AgentAvatar';
import { getThread } from '../threadIndex';
import { useAgent } from '../useAgent';
import { useBarPlace } from './barPlace';
import { LevelMeter } from './LevelMeter';
import { pauseReadAloud, stopReadAloud, useReading } from './readAloud';
import { showChat } from './showChat';
import '../../ui/Popover.css';
import './voiceTalk.css';

export function ReadBar() {
  const { tr } = useI18n();
  const { message, agentRef, isPaused, line } = useReading();
  const isSmall = useBarPlace(({ isInChat }) => !isInChat);
  const agent = useAgent(agentRef, getThread(message?.threadId ?? '')?.provider);
  if (!message) return null;
  const size = isSmall ? 'sm' : 'md';
  const life = line === '' ? 'thinking' : isPaused ? null : 'speaking';
  const face = <AgentAvatar agent={agent} life={life} />;
  return (
    <section className={cx('voice-bar', 'voice-bar--read', 'ui-popover', isSmall && 'is-small')} aria-label={tr('Czyta na głos: {name}', { name: agent.name })} data-testid="read-bar" data-place={isSmall ? 'foot' : 'chat'} data-keeps-clear={isSmall ? '' : undefined}>
      <div className="voice-bar__row">
        {isSmall ? (
          <Button variant="ghost" size="sm" className="voice-bar__who" aria-label={`${agent.name} - ${tr('Otwórz czat')}`} title={tr('Otwórz czat')} testId="read-chat" onClick={() => showChat(message.threadId, agentRef)}>{face}</Button>
        ) : face}
        {/* A screen reader would speak over the voice. */}
        <span className="sr-only" role="status">{line === '' ? tr('Przygotowuję głos') : ''}</span>
        <span className="voice-bar__now voice-bar__state" aria-hidden="true">
          <LevelMeter bars={isSmall ? 10 : 20} height={16} />
          <span className="voice-bar__words" data-testid="read-line">{line || tr('Przygotowuję głos')}</span>
        </span>
        <IconButton icon={isPaused ? 'play' : 'pause'} size={size} label={tr(isPaused ? 'Wznów' : 'Wstrzymaj')} testId="read-pause" onClick={() => pauseReadAloud(!isPaused)} />
        <IconButton icon="stop" size={size} label={tr('Przestań czytać')} testId="read-stop" onClick={() => void stopReadAloud()} />
      </div>
    </section>
  );
}
