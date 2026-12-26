/** What the characters are called. A new agent without a name gets that of its face. */
import type { FaceId } from '../../../shared/agentFaces';
import type { MessageKey } from '../../../shared/i18n';

export const FACE_LABELS: Readonly<Record<FaceId, MessageKey>> = {
  owl: 'Sowa', cat: 'Kot', bear: 'Miś', robot: 'Robot', sprout: 'Kiełek', hedgehog: 'Jeżyk', frog: 'Żabka', rabbit: 'Królik',
};
