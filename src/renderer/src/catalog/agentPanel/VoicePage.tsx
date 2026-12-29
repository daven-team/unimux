/** Which voice reads the answers of one agent. */
import { useEffect } from 'react';
import { isBestSpeaker, SPEAKERS, speakerWords, type SpeakerId } from '../../../../shared/voice';
import { useSample } from '../../agent/voice/useSample';
import { isComing, useVoicePacks, watchVoiceStatus } from '../../agent/voice/voiceStatus';
import { useI18n } from '../../i18n';
import { Badge } from '../../ui/Badge';
import { IconButton } from '../../ui/IconButton';
import { Radio } from '../../ui/Radio';
import { RowCard } from '../../ui/RowCard';
import { setAgentPrefs, useAgentPrefs } from './agentPrefs';
import { PanelPage } from './PanelPage';

export function VoicePage({ agentRef, onBack }: { agentRef: string; onBack: () => void }) {
  const { tr } = useI18n();
  const { speaker } = useAgentPrefs(agentRef);
  const { now, play, stop } = useSample();
  const isLoading = useVoicePacks().some((pack) => pack.id === 'supertonic-3' && isComing(pack));
  useEffect(watchVoiceStatus, []);
  const choose = (next: SpeakerId | undefined) => setAgentPrefs(agentRef, { speaker: next });
  return (
    <PanelPage title={tr('Głos')} onBack={onBack}>
      <RowCard>
        <div className="ui-card__rows" role="radiogroup" aria-label={tr('Głos')}>
          <div className="agent-panel__choice"><Radio name="agent-voice" checked={speaker === undefined} label={tr('Domyślny')} testId="agent-panel-voice-default" onChange={() => choose(undefined)} /></div>
          {SPEAKERS.map((id) => {
            const { key, params } = speakerWords(id);
            const name = tr(key, params);
            const isMine = now?.speaker === id;
            return (
              <div key={id} className="agent-panel__choice">
                <Radio name="agent-voice" checked={speaker === id} label={<span className="agent-panel__voice">{name}{isBestSpeaker(id) && <Badge>{tr('Zalecany')}</Badge>}</span>} testId={`agent-panel-voice-${id}`} onChange={() => choose(id)} />
                <IconButton
                  icon={isMine && now.isPlaying ? 'stop' : 'volume'} size="sm" spinning={isMine && !now.isPlaying && !isLoading ? true : undefined} disabled={isMine && isLoading}
                  label={`${tr(isMine && now.isPlaying ? 'Przestań czytać' : 'Odsłuchaj')}: ${name}`} testId={`agent-panel-sample-${id}`} onClick={() => (isMine && now.isPlaying ? stop() : void play(id))}
                />
              </div>
            );
          })}
        </div>
      </RowCard>
      <p className="agent-panel__note">{tr('Tym głosem agent czyta odpowiedzi i mówi w rozmowie.')}</p>
    </PanelPage>
  );
}
