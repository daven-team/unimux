/** One item of the gallery: its whole text, what it may do and where it goes, and adding it. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AgentEntry } from '../../../shared/catalog';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName } from '../../../shared/providers';
import type { SkillEntry, SkillScope } from '../../../shared/skills';
import type { Step, Workflow } from '../../../shared/workflows';
import { agentTransportOf } from '../agent/composerLogic';
import { AgentAvatar } from '../agent/AgentAvatar';
import { agentName, freeTitle, NAME_PROBLEM, shownName, TAKEN_PROBLEM } from '../catalog/agentForm';
import { openAgentEditor } from '../catalog/agentEditorHost';
import { ERRORS } from '../catalog/problemText';
import { SKILL_ERRORS } from '../catalog/skillActions';
import { isSkillName } from '../catalog/skillsView';
import { renderMarkdown } from '../components/MarkdownPreview';
import { useI18n } from '../i18n';
import { addPrompt, openLibraryItem } from '../library/libraryUi';
import { AgentSelect, useAgents, usualAgent } from '../routines/agentChoice';
import { STEP_KINDS } from '../routines/workflowForm';
import { openRailView } from '../shell/railView';
import { useStore } from '../store';
import { Button, Callout, Dialog, Field, Input, SegmentedControl, Select } from '../ui';
import { starterSkill } from './content';
import { readStarterFile } from './content/starterFile';
import { addedAgent, addedPrompt, addedWorkflow, agentDefinition, freeAgentName, workflowDraft, workflowSteps } from './drafts';
import { addAgent, addSkill, startConversation, type AddedAgent } from './galleryActions';
import type { StarterAgent, StarterFlow, StarterItem, StarterPrompt, StarterSkill } from './types';
import { addedSkill, agentProviders, copyProviders, disabledSkill, neededSkill, type NeededSkill, type OwnItems } from './useOwnItems';

interface PreviewProps<T extends StarterItem> {
  item: T;
  own: OwnItems;
  projectId: string | null;
  onClose: () => void;
}

interface FrameProps extends Pick<PreviewProps<StarterItem>, 'item' | 'onClose'> {
  facts: readonly { label: MessageKey; value: ReactNode }[];
  /** What the user chooses before the item is added. */
  children?: ReactNode;
  /** A choice that may find the item in one place and not in another, so it stays in both. */
  choice?: ReactNode;
  notice?: ReactNode;
  /** Where the item is, once the user has it. */
  added: string | null;
  actions: ReactNode;
  isBusy?: boolean;
  textTitle: MessageKey;
  text: ReactNode;
}

function PreviewFrame({ item, onClose, facts, children, choice, notice, added, actions, isBusy = false, textTitle, text }: FrameProps) {
  const { tr } = useI18n();
  const foot = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const isAdded = added !== null;
  const wasAdded = useRef(isAdded);
  // The button that added it is gone: the next step takes the focus. Another choice keeps it.
  useEffect(() => {
    if (isAdded && !wasAdded.current && !form.current?.contains(document.activeElement)) foot.current?.querySelector<HTMLElement>('button:last-child')?.focus();
    wasAdded.current = isAdded;
  }, [isAdded]);
  return (
    <Dialog
      open
      size="lg"
      title={tr(item.title)}
      testId="gallery-preview"
      className="starter-preview"
      initialFocus="dialog"
      dismissable={!isBusy}
      onClose={onClose}
      footer={<div ref={foot} className="starter-preview__actions"><Button disabled={isBusy} onClick={onClose} testId="gallery-close">{tr('Zamknij')}</Button>{actions}</div>}
    >
      <div className="starter-preview__body">
        <p className="starter-preview__about">{tr(item.about)}</p>
        <div role="status">
          {isAdded && <Callout tone="ok" title={tr('Już dodane')} testId="gallery-added"><span className="starter-preview__path">{added}</span></Callout>}
        </div>
        {notice}
        {((!isAdded && children) || choice) && <div ref={form} className="starter-preview__form">{!isAdded && children}{choice}</div>}
        <dl className="starter-preview__facts">
          {facts.map(({ label, value }) => <div key={label} className="starter-preview__fact"><dt>{tr(label)}</dt><dd>{value}</dd></div>)}
        </dl>
        <section className="starter-preview__content" aria-label={tr(textTitle)} tabIndex={0} data-testid="gallery-text">
          <h3 className="starter-preview__heading">{tr(textTitle)}</h3>
          {text}
        </section>
      </div>
    </Dialog>
  );
}

/** The text comes from this gallery; it is drawn the way the notes and files are. */
function MarkdownText({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className="markdown-preview starter-preview__text" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Above a text in English: whom it is for. The description is the part of it by which an agent knows when to use the item. */
function ForAgents({ description }: { description: string }) {
  const { tr } = useI18n();
  return (
    <>
      <p className="starter-preview__muted">{tr('Po angielsku, bo czyta to agent. Tobie odpowiada w Twoim języku.')}</p>
      <p className="starter-preview__description" lang="en">{description}</p>
    </>
  );
}

const SKILL_STATES: Record<NeededSkill, MessageKey> = {
  new: 'zostanie dodana razem z agentem',
  same: 'już ją masz',
  own: 'masz własną o tej nazwie i agent użyje Twojej',
  disabled: 'masz ją wyłączoną; włącz ją na stronie Umiejętności, żeby agent z niej korzystał',
};

/** The folder of the files next to this one, or how the app calls it while there is none. */
const folderOf = (path: string | null | undefined, parts: number, fallback: string): string => {
  const folder = path?.split(/[\\/]/).slice(0, -parts).join(path.includes('\\') ? '\\' : '/');
  return folder || fallback;
};
const inFolder = (folder: string, ...parts: string[]): string => [folder, ...parts].join(folder.includes('\\') ? '\\' : '/');

/** What an agent with the permission to ask may do without a question: that depends on its provider (`policy.rs`, `codex/map.rs`). */
function Rights({ provider }: { provider: string }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const name = providerDisplayName(provider, settings);
  switch (agentTransportOf(provider)) {
    case 'pi-rpc': return <Callout tone="warning" testId="gallery-rights">{tr('{provider} nie pyta o zgodę: ten wątek działa z pełnym dostępem.', { provider: name })}</Callout>;
    case 'codex-app-server': return <span data-testid="gallery-rights">{tr('{provider} zmienia pliki projektu i uruchamia w nim polecenia bez pytania. Pyta, zanim wyjdzie poza jego folder.', { provider: name })}</span>;
    default: return <span data-testid="gallery-rights">{tr('Agent pyta, zanim coś zmieni albo uruchomi.')}</span>;
  }
}

/** Saving one skill brings the copies of all of them up to date (`sync_mirrors` of unimux-catalog). */
function SkillCopies({ own }: { own: OwnItems }) {
  const { tr } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const providers = copyProviders(agentProviders(own.agents)).map((id) => providerDisplayName(id, settings));
  if (providers.length === 0) return null;
  return (
    <span className="starter-preview__muted" data-testid="gallery-copies">
      {tr('unimux zapisze też kopie wszystkich Twoich umiejętności dla {providers}, także w folderach projektów, które mają własne umiejętności.', { providers: providers.join(', ') })}
    </span>
  );
}

function AgentPreview({ item, own, projectId, onClose }: PreviewProps<StarterAgent>) {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const [typed, setTyped] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [result, setResult] = useState<AddedAgent | null>(null);

  const ownAgents = own.agents.filter(({ scope }) => scope !== 'builtin');
  const names = ownAgents.map(agentName);
  const name = typed ?? freeAgentName(item.id, names);
  const providers = agentProviders(own.agents);
  const usual = settings.defaultProvider ?? 'claude';
  const provider = chosen ?? (providers.includes(usual) ? usual : providers.includes('claude') ? 'claude' : providers[0] ?? 'claude');
  const added: AgentEntry | undefined = result?.entry ?? addedAgent(item, own.agents);
  const skills = item.skills.flatMap((id) => starterSkill(id) ?? []);
  const newSkills = skills.filter((skill) => neededSkill(skill, own) === 'new');

  const isTaken = ownAgents.some((entry) => entry.scope === 'unimux' && agentName(entry) === name);
  // Agents follow the same rule for names as skills.
  const nameError = !isSkillName(name) ? NAME_PROBLEM : isTaken ? TAKEN_PROBLEM : null;
  const failure = result?.failure;

  async function add(): Promise<void> {
    if (isBusy || nameError) return;
    setBusy(true);
    const displayName = freeTitle(tr(item.title), ownAgents.map(shownName));
    setResult(await addAgent(agentDefinition(item, name, displayName, provider, language), skills));
    setBusy(false);
  }

  const folder = folderOf(own.agents.find(({ scope }) => scope === 'unimux')?.path, 1, 'unimux/agents');
  return (
    <PreviewFrame
      item={item}
      onClose={onClose}
      isBusy={isBusy}
      added={added ? added.path ?? agentName(added) : null}
      notice={failure && !added && (
        <Callout tone="danger" title={tr(failure.part === 'skill' ? 'Nie udało się dodać umiejętności {name}' : 'Nie udało się dodać agenta {name}', { name: failure.name })} testId="gallery-failure">
          <p className="starter-preview__line">{tr((failure.part === 'skill' ? SKILL_ERRORS : ERRORS)[failure.code])}</p>
          {result.skills.length > 0 && <p className="starter-preview__line">{tr('Dodane umiejętności: {names}.', { names: result.skills.join(', ') })}</p>}
          {failure.part === 'skill' && <p className="starter-preview__line">{tr('Agent nie został dodany.')}</p>}
        </Callout>
      )}
      actions={added ? (
        <>
          <Button testId="gallery-edit" onClick={() => { onClose(); openAgentEditor({ agentRef: added.agentRef, projectId: projectId ?? '' }); }}>{tr('Edytuj')}</Button>
          <Button variant="primary" disabled={projectId === null} title={projectId === null ? tr('Najpierw dodaj projekt') : undefined} testId="gallery-start" onClick={() => { if (projectId !== null) { onClose(); startConversation(added.agentRef, projectId); } }}>{tr('Rozpocznij rozmowę')}</Button>
        </>
      ) : <Button variant="primary" loading={isBusy} disabled={nameError !== null} testId="gallery-add" onClick={() => void add()}>{tr('Dodaj')}</Button>}
      facts={[
        { label: 'Czym się zajmuje', value: <span className="starter-preview__job"><AgentAvatar agent={{ ...item, provider, builtin: false }} />{tr(item.job)}</span> },
        { label: 'Pierwsze zadania', value: <ul className="starter-preview__skills" data-testid="gallery-starters">{item.starters.map((text) => <li key={text}>{tr(text)}</li>)}</ul> },
        { label: 'Uprawnienia', value: <Rights provider={added ? added.def.unimux?.provider || 'claude' : provider} /> },
        ...(skills.length > 0 ? [{
          label: 'Umiejętności' as const,
          value: (
            <ul className="starter-preview__skills">
              {skills.map((skill) => (
                <li key={skill.id} data-testid={`gallery-skill-${skill.id}`}>
                  <details>
                    <summary>{tr(skill.title)} <span className="starter-preview__muted">({skill.id}) {added ? '' : tr(SKILL_STATES[neededSkill(skill, own)])}</span></summary>
                    <MarkdownText text={readStarterFile(skill.text).body} />
                  </details>
                </li>
              ))}
            </ul>
          ),
        }] : []),
        ...(added ? [] : [{
          label: 'Miejsce' as const,
          value: (
            <>
              <span className="starter-preview__path">{inFolder(folder, `${name}.md`)}</span>
              {newSkills.map(({ id }) => <span key={id} className="starter-preview__path">{skillPath(own, 'user', null, id)}</span>)}
              {newSkills.length > 0 && <SkillCopies own={own} />}
            </>
          ),
        }]),
      ]}
      textTitle="Instrukcje"
      text={<><ForAgents description={item.description} /><MarkdownText text={item.instructions} /></>}
    >
      <Field label={tr('Nazwa')} error={nameError && tr(nameError)} hint={typed === null && name !== item.id ? tr('Nazwa {name} jest zajęta, więc ta jest inna.', { name: item.id }) : undefined}>
        <Input value={name} onChange={setTyped} disabled={isBusy} testId="gallery-name" />
      </Field>
      <Field label={tr('Dostawca')}>
        <Select value={provider} disabled={isBusy} onChange={(e) => setChosen(e.target.value)} testId="gallery-provider">
          {!providers.includes(provider) && <option value={provider}>{providerDisplayName(provider, settings)}</option>}
          {providers.map((id) => <option key={id} value={id}>{providerDisplayName(id, settings)}</option>)}
        </Select>
      </Field>
    </PreviewFrame>
  );
}

/** Where a skill goes: next to those of the same place, if there is one that the CLIs read. */
function skillPath(own: OwnItems, scope: SkillScope, projectPath: string | null, name: string): string {
  const neighbour = own.skills.find((entry) => entry.scope === scope && entry.enabled)?.path;
  const fallback = projectPath === null ? '~/.claude/skills' : inFolder(projectPath, '.claude', 'skills');
  return inFolder(folderOf(neighbour, 2, fallback), name, 'SKILL.md');
}

function SkillPreview({ item, own, projectId, onClose, onEdit }: PreviewProps<StarterSkill> & { onEdit: (skillRef: string) => void }) {
  const { tr } = useI18n();
  const projectPath = useStore((st) => st.s.projects.find((p) => p.id === projectId)?.path ?? '');
  const [scope, setScope] = useState<SkillScope>('user');
  const [typed, setTyped] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SkillEntry | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);

  const taken = own.skills.filter((entry) => entry.scope === scope).map((entry) => entry.name);
  const name = typed ?? freeAgentName(item.id, taken);
  const nameError = !isSkillName(name) ? NAME_PROBLEM : taken.includes(name) ? SKILL_ERRORS.exists : null;
  const added = saved ?? addedSkill(item, own, scope);
  const isOff = !added && disabledSkill(item, own, scope) !== undefined;

  async function add(): Promise<void> {
    if (isBusy || nameError) return;
    setBusy(true);
    const result = await addSkill(item, name, scope === 'project' ? projectId : null);
    setBusy(false);
    if (result.ok) setSaved(result.entry);
    else setError(SKILL_ERRORS[result.code]);
  }

  return (
    <PreviewFrame
      item={item}
      onClose={onClose}
      isBusy={isBusy}
      added={added ? added.path : null}
      notice={!added && (
        <>
          {error && <Callout tone="danger" testId="gallery-failure">{tr(error)}</Callout>}
          {isOff && <Callout tone="info" testId="gallery-disabled">{tr('Masz już tę umiejętność, ale jest wyłączona. Włącz ją na stronie Umiejętności albo dodaj drugą.')}</Callout>}
        </>
      )}
      actions={added
        ? <Button variant="primary" testId="gallery-edit" onClick={() => { onClose(); onEdit(added.skillRef); }}>{tr('Edytuj')}</Button>
        : <Button variant="primary" loading={isBusy} disabled={nameError !== null} testId="gallery-add" onClick={() => void add()}>{tr('Dodaj')}</Button>}
      facts={[
        { label: 'Uprawnienia', value: tr('To same instrukcje, bez skryptów. Agent ma dalej tylko swoje uprawnienia.') },
        ...(added ? [] : [{ label: 'Miejsce' as const, value: <><span className="starter-preview__path">{skillPath(own, scope, scope === 'project' ? projectPath : null, name)}</span><SkillCopies own={own} /></> }]),
      ]}
      textTitle="Zawartość SKILL.md"
      text={<><ForAgents description={item.description} /><MarkdownText text={readStarterFile(item.text).body} /></>}
      choice={projectPath !== '' && saved === null && (
        <SegmentedControl
          ariaLabel={tr('Miejsce')}
          value={scope}
          disabled={isBusy}
          wrap
          testId="gallery-scope"
          options={[{ value: 'user', label: tr('Wszystkie projekty'), testId: 'gallery-scope-user' }, { value: 'project', label: tr('Ten projekt'), testId: 'gallery-scope-project' }]}
          onChange={setScope}
        />
      )}
    >
      <Field label={tr('Nazwa')} error={nameError && tr(nameError)} hint={typed === null && name !== item.id ? tr('Nazwa {name} jest zajęta, więc ta jest inna.', { name: item.id }) : undefined}>
        <Input value={name} onChange={setTyped} disabled={isBusy} testId="gallery-name" />
      </Field>
    </PreviewFrame>
  );
}

function PromptPreview({ item, projectId, onClose }: Omit<PreviewProps<StarterPrompt>, 'own'>) {
  const { tr, language } = useI18n();
  const snippets = useStore((st) => st.s.snippets);
  const added = addedPrompt(item, snippets, projectId);
  const text = item.texts[language];
  return (
    <PreviewFrame
      item={item}
      onClose={onClose}
      added={added ? `${tr('Biblioteka')}: ${added.name}` : null}
      actions={added
        ? <Button variant="primary" testId="gallery-edit" onClick={() => { onClose(); openLibraryItem(added.id); }}>{tr('Pokaż w bibliotece')}</Button>
        : <Button variant="primary" testId="gallery-add" onClick={() => addPrompt(freeTitle(tr(item.title), snippets.map(({ name }) => name)), text)}>{tr('Dodaj')}</Button>}
      facts={[
        { label: 'Uprawnienia', value: tr('To tylko tekst. Nic się nie dzieje, dopóki go nie wyślesz.') },
        ...(added ? [] : [{ label: 'Miejsce' as const, value: `${tr('Biblioteka')}: ${tr('Wszystkie projekty')}` }]),
      ]}
      textTitle="Prompt"
      text={<p className="starter-preview__plain">{text}</p>}
    />
  );
}

function StepTexts({ steps }: { steps: readonly Step[] }) {
  const { tr } = useI18n();
  return (
    <ol className="starter-preview__steps">
      {steps.map((step) => (
        <li key={step.id}>
          <p className="starter-preview__step">{step.title} <span className="starter-preview__muted">({tr(STEP_KINDS[step.kind].label)})</span></p>
          {(step.kind === 'condition' || step.kind === 'branch') && <code>{step.expr}</code>}
          {(step.kind === 'approval' || step.kind === 'notify') && <p className="starter-preview__plain">{step.text}</p>}
          {step.kind === 'prompt' && (
            <>
              <p className="starter-preview__plain">{step.template}</p>
              <p className="starter-preview__plain starter-preview__muted">{tr('Odpowiedzi (nazwa: typ)')}{'\n'}{step.outputs}</p>
            </>
          )}
          {step.kind === 'branch' && ([['Jeśli', step.thenSteps], ['W przeciwnym razie', step.elseSteps]] as const).map(([label, inside]) => inside.length > 0 && (
            <div key={label}>
              <p className="starter-preview__muted starter-preview__line">{tr(label)}</p>
              <StepTexts steps={inside} />
            </div>
          ))}
        </li>
      ))}
    </ol>
  );
}

function FlowPreview({ item, own, projectId, onClose, onEdit }: PreviewProps<StarterFlow> & { onEdit: (draft: Workflow) => void }) {
  const { tr, language } = useI18n();
  const agents = useAgents(projectId ?? '');
  const [chosen, setChosen] = useState<string | null>(null);
  const agentRef = chosen ?? usualAgent(agents);
  const added = addedWorkflow(item, own.workflows);
  const steps = workflowSteps(item, language, agentRef);
  const names = own.workflows.map(({ name }) => name);
  return (
    <PreviewFrame
      item={item}
      onClose={onClose}
      added={added ? `${tr('Przepływy pracy')}: ${added.name}` : null}
      actions={added
        ? <Button variant="primary" testId="gallery-edit" onClick={() => { onClose(); openRailView('workflows'); }}>{tr('Pokaż przepływy pracy')}</Button>
        : (
          <Button
            variant="primary"
            disabled={projectId === null || !agentRef}
            title={projectId === null ? tr('Najpierw dodaj projekt') : undefined}
            testId="gallery-add"
            onClick={() => { if (projectId !== null) { onClose(); onEdit(workflowDraft(item, language, agentRef, freeTitle(tr(item.title), names), projectId)); } }}
          >
            {tr('Otwórz w edytorze')}
          </Button>
        )}
      facts={[
        { label: 'Uprawnienia', value: tr('Uruchamiasz go ręcznie, a kroki mają uprawnienia wybranego agenta.') },
        ...(added ? [] : [{ label: 'Miejsce' as const, value: tr('Ten projekt. Nic się nie zapisze, dopóki nie zapiszesz go w edytorze.') }]),
        ...(item.flow.inProjectFolder ? [{ label: 'Folder' as const, value: tr('Zawsze folder projektu, bo sprawdza zmiany, których nie ma w commicie.') }] : []),
        ...(item.flow.inputs.length > 0 ? [{
          label: 'Zmienne' as const,
          value: item.flow.inputs.map(({ name, about }) => <span key={name} className="starter-preview__input"><code>{name}</code>: {tr(about)}</span>),
        }] : []),
      ]}
      textTitle="Kroki"
      text={<StepTexts steps={steps} />}
    >
      {projectId !== null && (
        <Field label={tr('Agent, który wykona kroki')}>
          <AgentSelect agents={agents} value={agentRef} onChange={setChosen} testId="gallery-agent" />
        </Field>
      )}
    </PreviewFrame>
  );
}

export interface GalleryPreviewProps extends PreviewProps<StarterItem> {
  onEditSkill: (skillRef: string) => void;
  onEditWorkflow: (draft: Workflow) => void;
}

export function GalleryPreview({ item, onEditSkill, onEditWorkflow, ...rest }: GalleryPreviewProps) {
  switch (item.kind) {
    case 'agent': return <AgentPreview item={item} {...rest} />;
    case 'skill': return <SkillPreview item={item} onEdit={onEditSkill} {...rest} />;
    case 'prompt': return <PromptPreview item={item} projectId={rest.projectId} onClose={rest.onClose} />;
    case 'workflow': return <FlowPreview item={item} onEdit={onEditWorkflow} {...rest} />;
  }
}
