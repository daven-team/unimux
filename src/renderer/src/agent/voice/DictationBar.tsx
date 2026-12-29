/** What the composer shows while it is dictated to: how loud it is, how long, and the two ways to end it. Send and Enter end it too. */
import { useI18n } from '../../i18n';
import { IconButton } from '../../ui/IconButton';
import { Spinner } from '../../ui/Spinner';
import { composerFieldOf } from '../composerField';
import { useDictation } from './dictationState';
import { cancelDictation, finishDictation } from './start';
import './voiceApp.css';

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

function Waveform() {
  const levels = useDictation((st) => st.levels);
  return (
    <span className="voice-wave" aria-hidden="true">
      <svg viewBox={`0 0 ${levels.length * 4 - 2} 20`}>
        {levels.map((level, i) => {
          const height = 2 + 18 * level;
          return <rect key={i} x={i * 4} y={(20 - height) / 2} width="2" height={height} rx="1" />;
        })}
      </svg>
    </span>
  );
}

export function DictationBar({ id }: { id: string }) {
  const { tr } = useI18n();
  const phase = useDictation((st) => st.phase);
  const seconds = useDictation((st) => st.seconds);
  const state = tr(phase === 'opening' ? 'Przygotowuję głos' : phase === 'recording' ? 'Słucham' : 'Zapisuję, co mówisz');
  return (
    <div className="voice-dictation" role="group" aria-label={tr('Dyktuj')} data-testid="voice-dictation" data-state={phase}>
      <span className="sr-only" role="status">{state}</span>
      {phase === 'recording' ? <Waveform /> : <span className="voice-wave" title={state}><Spinner /></span>}
      <span className="voice-dictation__still" aria-hidden="true">{state}</span>
      <span className="voice-dictation__time" aria-hidden="true">{clock(seconds)}</span>
      <IconButton
        icon="close" label={tr('Anuluj nagranie')} testId="voice-cancel"
        onClick={() => {
          cancelDictation(id);
          composerFieldOf(id)?.focus();
        }}
      />
      <IconButton icon="check" label={tr('Wstaw tekst')} disabled={phase !== 'recording'} testId="voice-insert" onClick={() => void finishDictation(id, 'write')} />
    </div>
  );
}
