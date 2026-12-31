/** The language the user speaks: what it is now, what it is called, and the rows of the menu that changes it. */
import { updateSettings } from '../../../../shared/state';
import { LANGUAGES } from '../../../../shared/languages';
import { speechLanguage, type SpeechLanguage, type VoiceSettings } from '../../../../shared/voice';
import { tr } from '../../i18n';
import { update, useStore } from '../../store';
import type { MenuItem } from '../../ui/types';
import { useVoice } from './voiceState';
import { spokenLanguage, useVoiceStatus } from './voiceStatus';

/** The small model has other files for another language: they come while the user goes on. */
function fetchFor(): void {
  const { talk, dictation } = useVoice.getState();
  if (talk !== null || dictation !== null) void window.mc.voice.prepare(talk === null ? 'dictation' : 'talk').catch(() => undefined);
}

export const saveVoice = (patch: VoiceSettings): void => update((st) => updateSettings(st, { voice: { ...st.settings.voice, ...patch } }));

export function useSpokenLanguage(): SpeechLanguage {
  const status = useVoiceStatus((st) => st.status);
  return speechLanguage(useStore((st) => st.s.settings.voice), status, navigator.languages);
}

/** All there is to choose, in the order of the lists. Each language has its own name. */
export const SPEECH_LANGUAGES: readonly SpeechLanguage[] = ['auto', ...LANGUAGES.map(({ code }) => code)];
export const nameOfSpeech = (language: SpeechLanguage): string => LANGUAGES.find(({ code }) => code === language)?.name ?? tr('Automatycznie');

export function languageItems(): MenuItem[] {
  const now = spokenLanguage();
  return [
    { header: tr('Język mowy') },
    ...SPEECH_LANGUAGES.map((language) => ({
      id: `language-${language}`, label: nameOfSpeech(language), checked: language === now, testId: `voice-language-${language}`, onSelect: () => {
        saveVoice({ language });
        fetchFor();
      },
    })),
  ];
}
