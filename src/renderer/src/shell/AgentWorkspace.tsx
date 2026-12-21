// The host of the Agent mode workspace (1.3.0, plan 03 SH-1): App.tsx mounts it on the first switch to Agent mode and keeps
// it mounted. The chat itself (agent/AgentMain.tsx, plan 06) loads on demand, so the CLI-only path never fetches its chunk.
import { LazyScreen } from '../components/LazyScreen';

const loadAgentMain = () => import('../agent/AgentMain').then((m) => ({ default: m.AgentMain }));

export function AgentWorkspace() {
  return <LazyScreen load={loadAgentMain} />;
}
