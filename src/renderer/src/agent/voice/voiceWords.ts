/** What the voice says of its downloads and of what goes wrong. */
import type { MessageKey, MessageParams } from '../../../../shared/i18n';
import type { SpeakerId, VoiceFault } from '../../../../shared/voice';
import type { MicFault } from './io';

/** A size in whole megabytes, as shops for apps count them. */
export const megabytes = (bytes: number, language: string): string =>
  new Intl.NumberFormat(language, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 }).format(bytes / 1e6);

/** "210 z 672 MB": the unit stands once. */
export function progressOf(done: number, bytes: number, language: string): { done: string; total: string } {
  // Never as much as there is before all of it is there.
  const whole = Math.min(Math.floor(done / 1e6), Math.round(bytes / 1e6));
  return { done: new Intl.NumberFormat(language).format(whole), total: megabytes(bytes, language) };
}

export interface Words { key: MessageKey; params?: MessageParams }

/** The ids are the ones of the model; the numbers follow the order the voices are offered in. */
const SPEAKER: Record<SpeakerId, Words> = {
  f2: { key: 'Kobiecy {n}', params: { n: 1 } }, m2: { key: 'Męski {n}', params: { n: 1 } }, f1: { key: 'Kobiecy {n}', params: { n: 2 } }, m1: { key: 'Męski {n}', params: { n: 2 } },
};
/** The name of a voice, wherever one is chosen. */
export const speakerWords = (id: SpeakerId): Words => SPEAKER[id];
/** One of the two that read best. */
export const isBestSpeaker = (id: SpeakerId): boolean => id === 'f2' || id === 'm2';

/** What went wrong, for the user. `size`: what the files need; `name`: the microphone. */
export function faultWords(fault: VoiceFault | MicFault, { size = '', name = '' }: { size?: string; name?: string } = {}): Words {
  switch (fault) {
    case 'network': return { key: 'Nie udało się pobrać głosu. Sprawdź internet i spróbuj ponownie.' };
    case 'disk': return { key: 'Na dysku brakuje miejsca. Głos potrzebuje {size}.', params: { size } };
    case 'damaged': return { key: 'Pobrany plik jest uszkodzony. Pobierz go jeszcze raz.' };
    case 'noEngine': return { key: 'Tej wersji unimuxa brakuje części, która obsługuje głos.' };
    case 'busy': return { key: 'Głos działa teraz w innym miejscu. Najpierw zakończ go tam.' };
    case 'micDenied':
      return {
        key: window.mc.platform === 'darwin'
          ? 'macOS nie pozwala używać mikrofonu. Włącz unimux na liście i uruchom go ponownie.'
          : 'Windows nie pozwala używać mikrofonu. Włącz dostęp dla aplikacji klasycznych.',
      };
    case 'micNone': return { key: 'Nie widzę mikrofonu. Podłącz go i spróbuj ponownie.' };
    case 'micBusy': return { key: 'Inny program używa mikrofonu.' };
    case 'micGone': return { key: 'Mikrofon został odłączony.' };
    case 'micSilent': return { key: 'Z mikrofonu „{name}” nic nie słychać. Sprawdź, czy nie jest wyciszony.', params: { name } };
    default: return { key: 'Głos przestał działać. Spróbuj ponownie.' };
  }
}
