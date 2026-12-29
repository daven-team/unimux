// How full the conversation of a chat is, and what its agent can do about it: compact, answer a question at the side. What a
// session said of itself (`AdapterCaps`) goes before what its kind can do. Pure.
import type { AdapterCaps, ContextUse } from './chatEvents';
import type { AgentTransport } from './providers.gen';

/** Longest side question. */
export const MAX_ASIDE = 8000;

/** Claude, Codex and Pi do both; of an ACP agent nobody knows before its session says so. */
const canByKind = (transport: AgentTransport | null): boolean => transport !== null && transport !== 'acp';

/** Whether "Kompaktuj" stands in the chat. */
export const canCompact = (transport: AgentTransport | null, caps: AdapterCaps | null): boolean => caps?.compact ?? canByKind(transport);

/** Whether a side question can be asked. */
export const canAskAside = (transport: AgentTransport | null, caps: AdapterCaps | null): boolean => caps?.side ?? canByKind(transport);

/** Whether the turn only sums the conversation up (`begin_compaction` in `unimux-chat/src/actor/aside.rs`): it is live alone, and no turn of the conversation. */
export const isSummaryTurn = (turnId: string): boolean => turnId.includes(':compact:');

/** The part that is taken, a whole number from 0 to 100. */
export const usedPercent = ({ used, window }: ContextUse): number =>
  (window > 0 ? Math.min(100, Math.max(0, Math.round((used / window) * 100))) : 0);
