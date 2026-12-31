/** The middle of Agent mode in an app without agents (a lazy chunk): a few ready ones, an own one, or a chat without any. */
import { useState } from 'react';
import { openNewAgent } from '../catalog/newAgentStore';
import { failureText } from '../catalog/newAgentActions';
import { addReadyAgent } from '../catalog/readyPage/addReadyAgent';
import { Lines, ReadyMedia } from '../catalog/readyPage/ReadyCard';
import { useI18n } from '../i18n';
import { AGENTS_TO_BEGIN_WITH } from '../starterGallery/content/agents';
import type { StarterAgent } from '../starterGallery/types';
import { chooseAppMode } from '../shell/appModeActions';
import { getS, toast, useStore } from '../store';
import { Button } from '../ui/Button';
import { ItemButton } from '../ui/Item';
import { openDraft, useAgentUi } from './agentUi';
import { focusComposer } from './focusComposer';
import { openChatWithoutAgent } from './newChatMenu';
import { useProviderViews, usualProvider } from './providerReady';
import './noAgentsYet.css';

const SHOWN = 4;

export function NoAgentsYet() {
  const { tr, language } = useI18n();
  const projectId = useStore((st) => st.s.activeProjectId);
  const views = useProviderViews() ?? [];
  const [adding, setAdding] = useState<string | null>(null);
  if (projectId === null) return null;

  /** Adds it as it is and opens its chat, unless the user went on to something else meanwhile. */
  async function add(item: StarterAgent): Promise<void> {
    if (adding !== null || projectId === null) return;
    setAdding(item.id);
    try {
      const [own, skills] = await Promise.all([window.mc.catalog.list(projectId), window.mc.skills.list(projectId)]);
      const { entry, failure } = await addReadyAgent(item, { own, skills, provider: usualProvider(views, getS().settings.defaultProvider), views, language });
      if (failure) toast(tr(failureText(failure)), 'error');
      const { visibleThreadId, draft, newAgentIn } = useAgentUi.getState();
      if (!entry || visibleThreadId !== null || draft !== null || newAgentIn !== null || getS().activeProjectId !== projectId) return;
      chooseAppMode('agent');
      openDraft(entry.agentRef, projectId);
      requestAnimationFrame(focusComposer);
    } catch {
      toast(tr('Coś poszło nie tak'), 'error');
    } finally {
      setAdding(null);
    }
  }

  return (
    <section className="no-agents" data-testid="no-agents-yet" aria-labelledby="no-agents-title" aria-busy={adding !== null}>
      <div className="no-agents__body">
        <h2 id="no-agents-title" className="no-agents__title">{tr('Dodaj pierwszego agenta')}</h2>
        <div className="no-agents__cards" inert={adding !== null}>
          {AGENTS_TO_BEGIN_WITH.slice(0, SHOWN).map((item) => (
            <ItemButton
              key={item.id}
              density="card"
              iconRight={null}
              media={<ReadyMedia item={item} />}
              title={tr(item.title)}
              description={<Lines>{tr(item.job)}</Lines>}
              testId={`no-agents-${item.id}`}
              onClick={() => void add(item)}
            />
          ))}
        </div>
        <div className="no-agents__own">
          <Button icon="plus" testId="no-agents-new" onClick={() => openNewAgent(projectId)}>{tr('Nowy agent')}</Button>
          <Button variant="ghost" testId="no-agents-chat" aria-haspopup="menu" onClick={(e) => void openChatWithoutAgent(e.currentTarget)}>{tr('Czat bez agenta')}</Button>
        </div>
      </div>
    </section>
  );
}
