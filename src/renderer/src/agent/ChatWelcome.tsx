/** What an empty chat says: whose it is, what this agent does and the first tasks its file offers. */
import { providerDisplayName, type ProviderId } from '../../../shared/providers';
import { PROVIDER_REGISTRY } from '../../../shared/providers.gen';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { AgentAvatar, useAgentJob } from './AgentAvatar';
import { useAgent, useAgentUi } from './agentUi';
import { contentOf, useComposerContent } from './composerContent';

/** The message with the example: below what the user wrote, in place of another example. */
export function withStarter(text: string, starter: string, starters: readonly string[]): string {
  const written = text.trimEnd();
  // Only what this put there: the sentence of the user may end like an example.
  const before = starters.filter((other) => written === other || written.endsWith(`\n\n${other}`)).sort((a, b) => b.length - a.length)[0];
  const own = (before ? written.slice(0, -before.length) : written).trimEnd();
  return own ? `${own}\n\n${starter}` : starter;
}

export interface ChatWelcomeProps {
  agentRef: string;
  provider?: ProviderId;
  /** The composer a first task goes to: a thread id or `draftKey`. */
  composerKey: string;
}

export function ChatWelcome({ agentRef, provider, composerKey: key }: ChatWelcomeProps) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const agent = useAgent(agentRef, provider);
  const job = useAgentJob(agent);
  const { starting = false } = useComposerContent(key);
  const starters = agent.starters ?? [];
  const hasTools = PROVIDER_REGISTRY.every((p) => p.id !== agent.provider || p.mcpInjection !== 'none');
  return (
    <div className="chat-welcome" data-testid="chat-welcome">
      <AgentAvatar agent={agent} size="lg" />
      <h3 className="chat-welcome__name">{agent.name}</h3>
      {job && <p className="chat-welcome__job">{job}</p>}
      {!hasTools && <p className="chat-welcome__note">{tr('{provider} nie ma narzędzi unimux. Pliki pokazuje, podając ich nazwy w odpowiedzi.', { provider: providerDisplayName(agent.provider, settings) })}</p>}
      {starters.length > 0 && (
        <div className="chat-welcome__starters" role="group" aria-labelledby="chat-welcome-hint">
          <p id="chat-welcome-hint" className="chat-welcome__note">{tr('Kliknij przykład, aby wstawić go do wiadomości:')}</p>
          {starters.map((text, i) => (
            <Button
              key={i}
              disabled={starting}
              testId={`chat-starter-${i}`}
              onClick={() => useAgentUi.setState({ composerSeed: { key, text: withStarter(contentOf(key).text, text, starters) } })}
            >
              {text}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
