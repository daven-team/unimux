/** The first use: what misses is loaded, with a line in the composer of the chat that asked. */
import type { VoicePackId, VoiceUse } from '../../../../shared/voice';
import { hearModelOf, packOfHear } from '../../../../shared/voice';
import { tr } from '../../i18n';
import { getLibraryChatTarget } from '../../library/chatTarget';
import { getS, getUi, toast } from '../../store';
import { isWindowShown } from '../../windowShown';
import { chatHost } from '../chatHost';
import { composerFieldOf } from '../composerField';
import { noteVoice } from './voiceTrouble';
import { useVoice } from './voiceState';
import { whenShown } from './whenShown';
import { isComing, spokenLanguage, useVoiceStatus, watchVoiceStatus } from './voiceStatus';

/** After so long a "ready" is news for a user who went elsewhere. */
const LONG_MS = 3000;

/** Whether the user has the field of this chat in front of them. The microphone never opens, or stays open, behind something else. */
export function isComposerShown(key: string): boolean {
  if (getLibraryChatTarget()?.threadId !== key || getUi().settingsActive) return false;
  return composerFieldOf(key)?.checkVisibility?.() !== false;
}

/** The files of a use. The small chat does not know which model the user chose: null. */
export function packsOf(use: VoiceUse): VoicePackId[] | null {
  if (chatHost().isSmall) return null;
  if (use === 'read') return ['supertonic-3'];
  const [language, { status }] = [spokenLanguage(), useVoiceStatus.getState()];
  const hear = packOfHear(hearModelOf(getS().settings.voice, language, status), language, status);
  return use === 'talk' ? [hear, 'supertonic-3'] : [hear];
}

/** How much of the files of a use is still to come: only that needs room. The answer of `prepare` may be here before the status that goes with it, so it is asked. */
async function sizeOf(use: VoiceUse): Promise<number> {
  const status = await window.mc.voice.status().catch(() => useVoiceStatus.getState().status);
  const packs = status?.packs ?? [];
  const wanted = packsOf(use);
  if (wanted) return packs.reduce((sum, { id, state, bytes, done }) => sum + (wanted.includes(id) && state !== 'ready' ? bytes - done : 0), 0);
  // The small chat only dictates, and that takes one model.
  return Math.max(0, ...packs.map(({ fault, bytes, done }) => (fault === 'disk' ? bytes - done : 0)));
}

/** Grows with every start and every cancel: only the last one counts. */
let round = 0;

/** Whether the voice is ready and the same chat is still on the screen: `isShown`, for one without a field. */
export async function prepareVoice(use: VoiceUse, key: string, isShown = isComposerShown): Promise<boolean> {
  const mine = ++round;
  const began = performance.now();
  watchVoiceStatus();
  noteVoice(null);
  useVoice.setState({ loading: { key, use } });
  const answer = await window.mc.voice.prepare(use).catch(() => ({ ok: false, fault: 'engine' }) as const);
  const bytes = !answer.ok && answer.fault === 'disk' ? await sizeOf(use) || answer.missingBytes : undefined;
  if (mine !== round) return false;
  useVoice.setState({ loading: null });
  if (!answer.ok) {
    if (answer.fault !== 'cancelled') noteVoice({ key, why: answer.fault, use, bytes });
    return false;
  }
  if (isShown(key) && isWindowShown()) return true;
  if (performance.now() - began > LONG_MS) whenShown(() => toast(tr('Głos jest gotowy.')));
  return false;
}

/** The user does not want it now. What is loaded already stays for the next time. */
export function cancelPrepare(): void {
  const { loading } = useVoice.getState();
  if (!loading) return;
  round += 1;
  useVoice.setState({ loading: null });
  const wanted = packsOf(loading.use);
  for (const pack of useVoiceStatus.getState().status?.packs ?? []) {
    if (isComing(pack) && (wanted?.includes(pack.id) ?? true)) void window.mc.voice.cancelFetch(pack.id);
  }
}
