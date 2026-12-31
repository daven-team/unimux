/** The agents of a team that an agent proposes: a line for each with what it may do, which opens to its instructions. */
import { useId, useState } from 'react';
import { agentModeSettingsOf } from '../../../shared/chat';
import type { AppAskAgent } from '../../../shared/chatEvents';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName } from '../../../shared/providers';
import { AgentAvatar } from '../agent/AgentAvatar';
import { faceColor, faceOf, jobOf } from '../agent/agentFace';
import { PERMISSION_LABELS } from '../agent/headerLogic';
import { visibleText } from '../dashboard/scriptText';
import { useI18n } from '../i18n';
import { effortName, modelName } from '../models/modelNames';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { CodeBox } from '../ui/CodeBox';
import './teamAgents.css';

function Agent({ agent }: { agent: AppAskAgent }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const [isOpen, setOpen] = useState(false);
  const body = useId();
  const { name, file, title, description, provider, model, effort, permission, icon, color, instructions } = agent;
  const job = jobOf(title, description);
  // What gives it more than its words is told without a click.
  const lists: [MessageKey, string[] | undefined][] = [['Serwery MCP', agent.mcpServers], ['Narzędzia', agent.tools], ['Umiejętności', agent.skills]];
  const runs = [
    model ? modelName(provider, model) : providerDisplayName(provider, settings), effort && effortName(effort), tr(PERMISSION_LABELS[permission ?? agentModeSettingsOf(settings).defaultPermission]),
    ...lists.flatMap(([key, names]) => (names?.length ? [`${tr(key)}: ${names.join(', ')}`] : [])),
  ].filter(Boolean).join(' \u00B7 ');
  return (
    <li className="team-agent" data-testid={`team-agent-${file}`}>
      <Button variant="ghost" className="team-agent__line" iconRight={isOpen ? 'chevron-down' : 'chevron-right'} aria-expanded={isOpen} aria-controls={isOpen ? body : undefined} onClick={() => setOpen(!isOpen)}>
        <AgentAvatar agent={{ provider, builtin: false, face: faceOf(icon, file, description), color: faceColor(color ?? null, null, file) }} size="md" />
        <span className="team-agent__words">
          <span className="team-agent__name">{visibleText(name)}</span>
          {job && <span className="team-agent__job">{visibleText(job)}</span>}
          <span className="team-agent__runs">{visibleText(runs)}</span>
        </span>
      </Button>
      {isOpen && (
        <div id={body} className="team-agent__body">
          <p>{visibleText(description)}</p>
          <CodeBox label={tr('Instrukcje')}>{visibleText(instructions)}</CodeBox>
        </div>
      )}
    </li>
  );
}

export function TeamAgents({ agents }: { agents: readonly AppAskAgent[] }) {
  return <ul className="team-agents" data-testid="team-agents">{agents.map((agent) => <Agent key={agent.file} agent={agent} />)}</ul>;
}
