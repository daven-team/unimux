/** What the composer shows while it is dictated to, in the place of the buttons that listen: how loud it is, how long, in which
 *  language, the way to drop it and the one to keep it. The words stand in the field already; send and Enter end it too. */
import { useI18n } from '../../i18n';
import { IconButton } from '../../ui/IconButton';
import { Spinner } from '../../ui/Spinner';
import { composerFieldOf } from '../composerField';
import { useDictation } from './dictationState';
import { LanguageButton } from './LanguageButton';
import { LevelMeter } from './LevelMeter';
import { cancelDictation } from './start';
import './voiceApp.css';

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

export function DictationBar({ id, onInsert }: { id: string; onInsert: () => void }) {
  const { tr } = useI18n();
  const phase = useDictation((st) => st.phase);
  const seconds = useDictation((st) => st.seconds);
  const state = tr(phase === 'opening' ? 'Przygotowuję głos' : phase === 'recording' ? 'Słucham' : 'Zapisuję, co mówisz');
  return (
    <div className="voice-dictation" role="group" aria-label={tr('Dyktuj')} data-testid="voice-dictation" data-state={phase}>
      <span className="sr-only" role="status">{state}</span>
      <span className="voice-wave" title={phase === 'recording' ? undefined : state}>{phase === 'recording' ? <LevelMeter bars={24} /> : <Spinner />}</span>
      <span className="voice-dictation__still" aria-hidden="true">{state}</span>
      <span className="voice-dictation__time" aria-hidden="true">{clock(seconds)}</span>
      <LanguageButton size="sm" />
      <IconButton
        icon="close" size="sm" label={tr('Anuluj nagranie')} testId="voice-cancel"
        onClick={() => {
          cancelDictation(id);
          composerFieldOf(id)?.focus();
        }}
      />
      <IconButton key="mic" icon="check" size="sm" className="voice-dictation__done" label={tr('Wstaw tekst')} disabled={phase !== 'recording'} testId="voice-insert" onClick={onInsert} />
    </div>
  );
}
