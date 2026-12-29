/** The line under the field that says what the user has to know of the voice: once that all of it stays here, and what went wrong. */
import { useI18n } from '../../i18n';
import { Problem } from '../../ui/Problem';
import type { Action } from '../../ui/types';
import { chatHost } from '../chatHost';
import { composerFieldOf } from '../composerField';
import { useDictation } from './dictationState';
import { startDictation, useVoice } from './start';
import { isHint, noteVoice, useVoiceNote } from './voiceTrouble';
import { isComing, useVoicePacks } from './voiceStatus';
import { faultWords, megabytes } from './voiceWords';

export function VoiceNote({ id }: { id: string }) {
  const { tr, language } = useI18n();
  const note = useVoiceNote((st) => (st.note?.key === id ? st.note : null));
  const isLoading = useVoice((voice) => voice.loading?.key === id);
  const isDictated = useVoice((voice) => voice.dictation === id);
  const isFirst = useVoicePacks().some(isComing) && isLoading;
  const seconds = useDictation((st) => st.secondsLeft);
  const isEnding = isDictated && seconds !== null;

  if (note && !isHint(note) && note.why !== 'micSilent') {
    const { why, use = 'dictation', bytes, name } = note;
    const { key, params } = faultWords(why as Parameters<typeof faultWords>[0], { size: bytes ? megabytes(bytes, language) : '', name });
    const again: Action = {
      label: tr(why === 'damaged' ? 'Pobierz jeszcze raz' : 'Spróbuj ponownie'), testId: 'voice-retry',
      onClick: () => (use === 'talk' ? chatHost().startTalk?.(id) : startDictation(id)),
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
  else if (note?.why === 'hidden') hint = tr('Dyktowanie skończyło się, bo okno było ukryte.');
  else if (note?.why === 'micSilent') {
    const { key, params } = faultWords('micSilent', { name: note.name });
    hint = tr(key, params);
  } else if (isFirst) hint = tr('Głos działa na tym komputerze. Nagrania nigdzie nie trafiają.');
  if (!hint) return null;
  // The seconds are for the eye: a screen reader would say every one of them.
  return <div className="chat-composer__hint voice-hint" role={isEnding ? 'timer' : 'status'} title={hint} data-testid="voice-hint">{hint}</div>;
}
