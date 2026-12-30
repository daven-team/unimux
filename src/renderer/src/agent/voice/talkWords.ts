/** What the bar of a conversation says: what goes on, and what went wrong. */
import type { MessageKey, MessageParams } from '../../../../shared/i18n';
import type { VoiceFault } from '../../../../shared/voice';
import { phaseOf, type TalkFault, type TalkHint, type TalkState } from '../../../../shared/voiceTalk';

export interface TalkWords { key: MessageKey; params?: MessageParams }

/** What goes on now, or how to speak; null: the conversation stopped, and the line below says why. */
export function stateWords(s: TalkState): MessageKey | null {
  switch (phaseOf(s)) {
    case 'opening': return 'Przygotowuję głos';
    case 'ready': return s.mode === 'hold' ? 'Przytrzymaj i mów' : s.isMuted ? 'Mikrofon wyciszony' : 'Słucham';
    // Not before the microphone hears: the first word would be lost.
    case 'hearing': return s.mode === 'free' ? 'Słucham' : s.isLive ? 'Mów' : 'Przygotowuję głos';
    case 'writing': return 'Zapisuję, co mówisz';
    case 'thinking': return 'Myśli';
    case 'speaking': return 'Mówi';
    case 'needsYou': return 'Czeka na Twoją decyzję';
    case 'stopped': return s.mode === 'hold' ? 'Przytrzymaj i mów' : null;
  }
}

export function faultKey(fault: TalkFault | VoiceFault): MessageKey {
  switch (fault) {
    case 'micDenied':
      return window.mc.platform === 'darwin'
        ? 'macOS nie pozwala używać mikrofonu. Włącz unimux na liście i uruchom go ponownie.'
        : 'Windows nie pozwala używać mikrofonu. Włącz dostęp dla aplikacji klasycznych.';
    case 'micNone': return 'Nie widzę mikrofonu. Podłącz go i spróbuj ponownie.';
    case 'micBusy': return 'Inny program używa mikrofonu.';
    case 'micGone': return 'Mikrofon został odłączony.';
    case 'busy': return 'Najpierw zakończ dyktowanie.';
    case 'noEngine': return 'Tej wersji unimuxa brakuje części, która obsługuje głos.';
    default: return 'Głos przestał działać. Spróbuj ponownie.';
  }
}

export function hintWords(hint: TalkHint, microphone: string): TalkWords {
  switch (hint) {
    case 'noWords': return { key: 'Nie usłyszałem słów. Powiedz to jeszcze raz.' };
    case 'micSilent': return { key: 'Z mikrofonu „{name}” nic nie słychać. Sprawdź, czy nie jest wyciszony.', params: { name: microphone } };
    case 'engine': return { key: 'Głos przestał działać. Spróbuj ponownie.' };
    case 'doubtful': return { key: 'Nie mam pewności, czy dobrze słyszę. Tekst jest w polu czatu.' };
    case 'notSent': return { key: 'Wiadomość nie wyszła. Jest w polu czatu.' };
  }
}
