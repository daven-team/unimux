/**
 * The unimux tools of the agents and the questions unimux asks before they remove, push or write somewhere (the same rule as
 * Rust `unimux_mcp::agent_tools`; test/fixtures/agent-tools-rule.json holds both to it). The switch of the tools is gone, so
 * they count as on; whoever had turned it off (`agentTools: false`) is asked, whatever they chose about the questions.
 */
export interface AgentTools {
  on: boolean;
  asks: boolean;
}

export const agentToolsOf = ({ agentTools, agentToolsConfirm }: { agentTools?: unknown; agentToolsConfirm?: unknown }): AgentTools =>
  ({ on: true, asks: agentTools === false || agentToolsConfirm !== false });
