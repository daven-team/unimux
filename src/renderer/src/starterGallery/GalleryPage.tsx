/** The gallery (rail page `gallery`, a lazy chunk): ready agents, skills, prompts and workflows to read, add and change. */
import { useState } from 'react';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName } from '../../../shared/providers';
import type { Workflow } from '../../../shared/workflows';
import { settingsSearchMatches } from '../../../shared/settingsSearch';
import { AgentAvatar } from '../agent/AgentAvatar';
import { SkillEditor } from '../catalog/SkillEditor';
import { useI18n } from '../i18n';
import { saveWorkflow, type SaveAnswer } from '../routines/workflowActions';
import { WorkflowEditor } from '../routines/WorkflowEditor';
import { openSettings } from '../settings/openSettings';
import { openRailView } from '../shell/railView';
import { useStore } from '../store';
import { Badge, Button, Card, EmptyState, Field, Input, SearchField, Skeleton, Tabs } from '../ui';
import type { IconName } from '../ui/types';
import { STARTER_AGENTS, STARTER_PROMPTS, STARTER_SKILLS, STARTER_WORKFLOWS } from './content';
import { addedAgent, addedPrompt, addedWorkflow } from './drafts';
import { askForAgent } from './galleryActions';
import { GalleryPreview } from './GalleryPreview';
import { showGalleryTab, useGalleryTab } from './openGallery';
import { GALLERY_TABS, type GalleryTab, type StarterItem } from './types';
import { addedSkill, agentProviders, hasUnimuxTools, useOwnItems, type OwnItems } from './useOwnItems';
import './starterGallery.css';

const TABS: Readonly<Record<GalleryTab, { label: MessageKey; icon: IconName; items: readonly StarterItem[] }>> = {
  agents: { label: 'Agenci', icon: 'agent', items: STARTER_AGENTS },
  skills: { label: 'Umiejętności', icon: 'skills', items: STARTER_SKILLS },
  prompts: { label: 'Prompty', icon: 'snippet', items: STARTER_PROMPTS },
  workflows: { label: 'Przepływy pracy', icon: 'workflows', items: STARTER_WORKFLOWS },
};

/** A sentence that becomes the first message to an agent, which creates the new one. */
function AskForAgent({ own, projectId }: { own: OwnItems; projectId: string | null }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const [wish, setWish] = useState('');
  const all = agentProviders(own.agents);
  const providers = all.filter(hasUnimuxTools);
  const usual = settings.defaultProvider ?? 'claude';
  const provider = providers.includes(usual) ? usual : providers[0];
  const canAsk = projectId !== null && provider !== undefined && settings.agentTools;
  return (
    <Card title={<h2 className="starter-gallery__name">{tr('Nie ma tu tego, czego potrzebujesz?')}</h2>} testId="gallery-ask">
      <form
        className="starter-gallery__ask"
        onSubmit={(e) => {
          e.preventDefault();
          if (canAsk && wish.trim()) askForAgent(wish, `builtin:${provider}`, projectId);
        }}
      >
        <Field className="starter-gallery__wish" label={tr('Opisz agenta jednym zdaniem')} hint={tr('Otworzy się rozmowa z gotową prośbą. Przeczytasz ją i wyślesz sam.')}>
          <Input value={wish} onChange={setWish} placeholder={tr('np. ktoś, kto sprawdza moje migracje SQL przed scaleniem')} disabled={!canAsk} testId="gallery-wish" />
        </Field>
        <Button type="submit" disabled={!canAsk || !wish.trim()} testId="gallery-ask-agent">{tr('Poproś agenta, żeby go stworzył')}</Button>
      </form>
      {!settings.agentTools && (
        <p className="starter-gallery__note">
          {tr('Agent nie może teraz stworzyć agenta, bo narzędzia unimux dla agentów są wyłączone.')} <Button variant="link" size="sm" testId="gallery-tools" onClick={() => openSettings('agents')}>{tr('Ustawienia')}</Button>
        </p>
      )}
      {settings.agentTools && provider === undefined && all.length > 0 && (
        <p className="starter-gallery__note" data-testid="gallery-no-tools">
          {tr('{providers} nie ma narzędzi unimux, więc nie zapisze nowego agenta. Włącz też innego dostawcę, na przykład Claude Code.', { providers: all.map((id) => providerDisplayName(id, settings)).join(', ') })}
        </p>
      )}
      {projectId === null && <p className="starter-gallery__note">{tr('Najpierw dodaj projekt')}</p>}
    </Card>
  );
}

export function GalleryPage() {
  const { tr } = useI18n();
  const project = useStore((st) => st.s.projects.find((p) => p.id === st.s.activeProjectId)) ?? null;
  const projectId = project?.id ?? null;
  const snippets = useStore((st) => st.s.snippets);
  const own = useOwnItems(projectId);
  const tab = useGalleryTab();
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState<StarterItem | null>(null);
  const [skillRef, setSkillRef] = useState<string | null>(null);
  const [draft, setDraft] = useState<Workflow | null>(null);

  const isSearch = query.trim() !== '';
  const found = (of: GalleryTab) => TABS[of].items.filter((item) => settingsSearchMatches(`${tr(item.title)} ${tr(item.about)} ${item.id}`, query));
  const items = found(tab);

  function isAdded(item: StarterItem): boolean {
    if (!own) return false;
    switch (item.kind) {
      case 'agent': return addedAgent(item, own.agents) !== undefined;
      case 'skill': return addedSkill(item, own) !== undefined;
      case 'prompt': return addedPrompt(item, snippets, projectId) !== undefined;
      case 'workflow': return addedWorkflow(item, own.workflows) !== undefined;
    }
  }
  async function save(workflow: Workflow): Promise<SaveAnswer> {
    const answer = await saveWorkflow(workflow);
    if (answer.ok) openRailView('workflows');
    return answer;
  }

  return (
    <div className="starter-gallery" data-testid="gallery-page">
      <header className="starter-gallery__head">
        <h1 className="starter-gallery__title">{tr('Galeria')}</h1>
        <SearchField className="starter-gallery__search" value={query} onChange={setQuery} placeholder={tr('Szukaj w galerii')} aria-label={tr('Szukaj w galerii')} testId="gallery-search" />
      </header>
      <Tabs
        value={tab}
        ariaLabel={tr('Galeria')}
        className="starter-gallery__tabs"
        testId="gallery-tabs"
        tabs={GALLERY_TABS.map((id) => ({ id, label: tr(TABS[id].label), icon: TABS[id].icon, testId: `gallery-tab-${id}`, ...(isSearch ? { badge: found(id).length } : {}) }))}
        onChange={(id) => showGalleryTab(id as GalleryTab)}
      />
      <div role="tabpanel" aria-label={tr(TABS[tab].label)} className="starter-gallery__panel">
        {own === null && <Skeleton lines={4} />}
        {own !== null && items.length === 0 && <EmptyState icon="search" title={tr('Brak wyników dla „{query}”', { query })} testId="gallery-none" />}
        {own !== null && items.length > 0 && (
          <ul className="starter-gallery__items">
            {items.map((item) => (
              <li key={item.id}>
                <Card
                  className="starter-gallery__card"
                  testId={`gallery-item-${item.id}`}
                  title={(
                    <span className="starter-gallery__face">
                      {item.kind === 'agent' && <AgentAvatar agent={{ ...item, provider: 'claude', builtin: false }} />}
                      <h2 className="starter-gallery__name" title={tr(item.title)}>{tr(item.title)}</h2>
                    </span>
                  )}
                  actions={isAdded(item) ? <Badge tone="ok" testId={`gallery-has-${item.id}`}>{tr('Już dodane')}</Badge> : undefined}
                >
                  <p className="starter-gallery__about">{tr(item.about)}</p>
                  <Button size="sm" aria-label={`${tr('Zobacz')}: ${tr(item.title)}`} testId={`gallery-open-${item.id}`} onClick={() => setShown(item)}>{tr('Zobacz')}</Button>
                </Card>
              </li>
            ))}
          </ul>
        )}
        {own !== null && tab === 'agents' && <AskForAgent own={own} projectId={projectId} />}
      </div>
      {shown && own && (
        <GalleryPreview key={shown.id} item={shown} own={own} projectId={projectId} onClose={() => setShown(null)} onEditSkill={setSkillRef} onEditWorkflow={setDraft} />
      )}
      {skillRef !== null && <SkillEditor key={skillRef} target={{ kind: 'edit', skillRef }} projectId={project?.path ? projectId : null} skills={own?.skills ?? []} onClose={() => setSkillRef(null)} />}
      {draft && <WorkflowEditor workflow={draft} onSave={save} onClose={() => setDraft(null)} />}
    </div>
  );
}

export default GalleryPage;
