import type { Reaction } from '../../../../shared/chatMarks';
import type { MessageKey } from '../../../../shared/i18n';
import type { IconName } from '../../ui/types';

/** How each reaction looks and what it is called. */
export const REACTION_LOOKS: Record<Reaction, { icon: IconName; label: MessageKey }> = {
  yes: { icon: 'thumb-up', label: 'Tak' },
  no: { icon: 'thumb-down', label: 'Nie' },
  heart: { icon: 'heart', label: 'Serce' },
  laugh: { icon: 'laugh', label: 'Śmiech' },
  look: { icon: 'eye', label: 'Patrzę na to' },
  done: { icon: 'check', label: 'Gotowe' },
};
