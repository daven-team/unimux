/** What everything that speaks needs: the words of a part, in which language and with which voice. */
import { agentModeSettingsOf } from '../../../../shared/chat';
import { translate } from '../../../../shared/i18n';
import type { Language } from '../../../../shared/languages';
import type { SpeakerId } from '../../../../shared/voice';
import { chosenLanguage, loadLanguage, tr } from '../../i18n';
import { getS, toast } from '../../store';
import type { SpokenPart } from './answerFeed';
import { useVoice } from './voiceState';
import { spokenLanguage } from './voiceStatus';

/** The language of an answer that does not tell its own: the one the user speaks, for the app may well be in another one. */
export function otherLanguage(): Language {
  const spoken = spokenLanguage();
  return spoken === 'auto' ? chosenLanguage() : spoken;
}

export async function wordsOf(part: SpokenPart): Promise<string> {
  if ('text' in part) return part.text;
  await loadLanguage(part.language).catch(() => undefined);
  return translate(part.language, part.key);
}

/** The voice of this agent; undefined: the one of the settings. */
export const speakerOf = (agentRef: string): SpeakerId | undefined => agentModeSettingsOf(getS().settings).agents?.[agentRef]?.speaker;

/** Why nothing that speaks can begin now: the user does, and hears it. */
export function isTaken(): boolean {
  const { dictation, talk } = useVoice.getState();
  if (dictation === null && talk === null) return false;
  toast(tr(talk === null ? 'Najpierw zakończ dyktowanie.' : 'Najpierw zakończ rozmowę głosową.'));
  return true;
}
