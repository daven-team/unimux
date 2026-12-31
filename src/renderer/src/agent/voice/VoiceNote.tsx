/** The line at the field that says what the user has to know of the voice: once that all of it stays here, and what went wrong. */
import type { VoiceUse } from '../../../../shared/voice';
import { useI18n } from '../../i18n';
import { Problem } from '../../ui/Problem';
import type { Action } from '../../ui/types';
import { chatHost } from '../chatHost';
import { composerFieldOf } from '../composerField';
import { useDictation } from './dictationState';
import { startDictation, useVoice } from './start';
import { isHint, noteVoice, useVoiceNote } from './voiceTrouble';
import { useVoiceLoad } from './voiceLoad';
import { readAgain } from './readAloud';
import { isComing, useVoicePacks } from './voiceStatus';
import { faultWords, megabytes } from './voiceWords';
import './voiceApp.css';

/** The first download: that nothing leaves the computer, and over it how far it is, which a narrow composer has no room for. */
function FirstUse({ use }: { use: VoiceUse }) {
  const { tr } = useI18n();
  const { words } = useVoiceLoad(use);
  return (
    <div className="chat-composer__hint voice-hint voice-first" data-testid="voice-hint">
      {/* The line in the composer says it to a screen reader. */}
      <div className="voice-first__words" aria-hidden="true">{words}</div>
      <div role="status">{tr(use === 'read' ? 'Głos działa na tym komputerze. Tekst nigdzie nie trafia.' : 'Głos działa na tym komputerze. Nagrania nigdzie nie trafiają.')}</div>
    </div>
  );
}

export function VoiceNote({ id }: { id: string }) {
  const { tr, language } = useI18n();
  const note = useVoiceNote((st) => (st.note?.key === id ? st.note : null));
  const loading = useVoice((voice) => (voice.loading?.key === id ? voice.loading.use : null));
  const isDictated = useVoice((voice) => voice.dictation === id);
  const isComingNow = useVoicePacks().some(isComing);
  const seconds = useDictation((st) => st.secondsLeft);
  const isEnding = isDictated && seconds !== null;

  if (note && !isHint(note) && note.why !== 'micSilent') {
    const { why, use = 'dictation', bytes, name } = note;
    const { key, params } = faultWords(why as Parameters<typeof faultWords>[0], { size: bytes ? megabytes(bytes, language) : '', name });
    const again: Action = {
      label: tr(why === 'damaged' ? 'Pobierz jeszcze raz' : 'Spróbuj ponownie'), testId: 'voice-retry',
      onClick: () => (use === 'talk' ? chatHost().startTalk?.(id) : use === 'read' ? readAgain() : startDictation(id)),
    };
    const settings: Action = { label: tr('Otwórz ustawienia'), testId: 'voice-settings', onClick: () => void window.mc.voice.openMicrophoneSettings() };
    const close = (): void => {
      noteVoice(null);
      composerFieldOf(id)?.focus();
    };
    return <Problem action={why === 'micDenied' ? settings : why === 'noEngine' ? undefined : again} onDismiss={close} testId="voice-problem">{tr(key, params)}</Problem>;
  }

  let hint = '';
  if (isEnding) hint = tr('Nagranie zatrzyma się za {seconds} s', { seconds });
  else if (note?.why === 'noWords') hint = tr('Nie usłyszałem słów. Powiedz to jeszcze raz.');
  else if (note?.why === 'doubtful') hint = tr('Nie mam pewności, czy dobrze słyszę. Tekst jest w polu czatu.');
  else if (note?.why === 'hidden') hint = tr('Dyktowanie skończyło się, bo okno było ukryte.');
  else if (note?.why === 'micSilent') {
    const { key, params } = faultWords('micSilent', { name: note.name });
    hint = tr(key, params);
  }
  if (!hint) return loading !== null && isComingNow ? <FirstUse use={loading} /> : null;
  // The seconds are for the eye: a screen reader would say every one of them.
  return <div className="chat-composer__hint voice-hint" role={isEnding ? 'timer' : 'status'} title={hint} data-testid="voice-hint">{hint}</div>;
}
