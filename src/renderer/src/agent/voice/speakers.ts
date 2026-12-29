/** The voices as the user chooses them, in the settings and for one agent: the best two first. Their ids stay what they are. */
import type { SpeakerId } from '../../../../shared/voice';
import { tr } from '../../i18n';

export const SPEAKER_ORDER: readonly SpeakerId[] = ['f2', 'm2', 'f1', 'm1'];
export const isBestSpeaker = (id: SpeakerId): boolean => id === 'f2' || id === 'm2';
/** The numbers follow the order, not the ids. */
export const speakerName = (id: SpeakerId): string => tr(id.startsWith('f') ? 'Kobiecy {n}' : 'Męski {n}', { n: isBestSpeaker(id) ? 1 : 2 });
