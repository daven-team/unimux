/** The first use: what misses is loaded, with a line in the composer of the chat that asked. */
import type { VoicePackId, VoiceUse } from '../../../../shared/voice';
import { resolveVoice } from '../../../../shared/voice';
import { tr } from '../../i18n';
import { getLibraryChatTarget } from '../../library/chatTarget';
import { getS, getUi, toast } from '../../store';
import { isWindowShown } from '../../windowShown';
import { chatHost } from '../chatHost';
import { composerFieldOf } from '../composerField';
import { noteVoice } from './voiceTrouble';
import { useVoice } from './voiceState';
import { isComing, useVoiceStatus, watchVoiceStatus } from './voiceStatus';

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
  const { hearModel } = resolveVoice(getS().settings.voice);
  return use === 'talk' ? [hearModel, 'supertonic-3'] : [hearModel];
}

/** Grows with every start and every cancel: only the last one counts. */
let round = 0;

/** Whether the voice is ready and the same chat is still on the screen. */
export async function prepareVoice(use: VoiceUse, key: string): Promise<boolean> {
  const mine = ++round;
  const began = performance.now();
  watchVoiceStatus();
  noteVoice(null);
  useVoice.setState({ loading: { key, use } });
  const answer = await window.mc.voice.prepare(use).catch(() => ({ ok: false, fault: 'engine' }) as const);
  if (mine !== round) return false;
  useVoice.setState({ loading: null });
  if (!answer.ok) {
    const { fault } = answer;
    const short = useVoiceStatus.getState().status?.packs.filter((pack) => pack.fault === 'disk') ?? [];
    if (fault !== 'cancelled') noteVoice({ key, why: fault, use, bytes: short.reduce((sum, { bytes }) => sum + bytes, 0) });
    return false;
  }
  if (isComposerShown(key) && isWindowShown()) return true;
  if (performance.now() - began > LONG_MS) toast(tr('Głos jest gotowy.'));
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
