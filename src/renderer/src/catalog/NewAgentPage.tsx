/** The page of a new agent, in the place of the chat (a lazy chunk): a face, a name, what it should help with. */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { agentModeSettingsOf, type PermissionLevel } from '../../../shared/chat';
import type { CliId } from '../../../shared/cliStatus';
import type { MessageKey } from '../../../shared/i18n';
import { providerSignInMethods, type ProviderId, type ProviderView } from '../../../shared/providers';
import { offerInstall } from '../actions';
import { AgentAvatar } from '../agent/AgentAvatar';
import { useAgentUi, useIsChatInFront } from '../agent/agentUi';
import { confirmFullAccess } from '../agent/chatChoices';
import { agentTransportOf } from '../agent/composerLogic';
import { asksNobody, levelOn, permissionChoices } from '../agent/headerLogic';
import { chatProviders, usualProvider, useProviderView, useProviderViews, whyNotReady } from '../agent/providerReady';
import { revealWork } from '../shell/rightPanelStore';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { NO_CHOICE } from '../models/choice';
import { ModelPicker } from '../models/ModelPicker';
import { startProviderSignIn } from '../providers/signIn';
import { startProviderUpdate } from '../providers/updates';
import { openSettings } from '../settings/openSettings';
import { frameNow } from '../shell/rightPanelStore';
import { matchesShortcut } from '../shortcuts';
import { STARTER_AGENTS } from '../starterGallery/content/agents';
import { starterSkill } from '../starterGallery/content/skills';
import { agentFrom } from '../starterGallery/drafts';
import type { StarterAgent } from '../starterGallery/types';
import { neededSkill, useOwnItems, type OwnItems } from '../starterGallery/useOwnItems';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { Chip } from '../ui/Chip';
import { cx } from '../ui/cx';
import { MoreToggle } from '../ui/DetailForm';
import { useConfirm } from '../ui/ConfirmDialog';
import { Field } from '../ui/Field';
import { Input } from '../ui/Input';
import { ItemButton } from '../ui/Item';
import { PageHead } from '../ui/PageHead';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Select } from '../ui/Select';
import { Textarea } from '../ui/Textarea';
import { agentName } from './agentForm';
import { FacePicker } from './FacePicker';
import { displayNameOf, hasMore, withBase, withoutBase, type NewAgent } from './newAgent';
import { createAgent, failureText } from './newAgentActions';
import { changeNewAgent, leaveNewAgent, useFreeName, useNewAgent } from './newAgentStore';
import { Lines, ReadyMedia } from './readyPage/ReadyCard';
import { skillLabels } from './skillTitle';
import { openReadyPage } from './views';
import './newAgent.css';

const MAX_TYPED_NAME = 60;

/** What stands in the way of the provider, and what is done about it. */
const STEPS: Readonly<Record<NonNullable<ReturnType<typeof whyNotReady>>, MessageKey>> = { signedOut: 'Zaloguj się', notInstalled: 'Zainstaluj', versionTooOld: 'Zaktualizuj' };

/** The row of the model while no provider can work: the one step it takes. The agent can be made without it. */
function ProviderStep({ view, why }: { view: ProviderView; why: keyof typeof STEPS }) {
  const { tr } = useI18n();
  const customProviders = useStore((st) => st.s.settings.customProviders);
  const provider = view.id;

  function run(el: HTMLElement): void {
    const hasWindow = provider === 'claude' || provider === 'codex';
    if (why === 'signedOut') startProviderSignIn(el, provider, providerSignInMethods(provider, customProviders));
    else if (why === 'versionTooOld') void startProviderUpdate(provider);
    else if (hasWindow) offerInstall(provider, { provider: provider as CliId, target: { type: 'main' } });
    else openSettings('providers', { provider });
  }

  return (
    <Button field className="model-field" iconRight="chevron-right" testId="agent-new-sign-in" onClick={(e) => run(e.currentTarget)}>
      <span className="model-field__label">{tr('Model')}</span>
      <ProviderIcon provider={provider} size={14} />
      <span>{tr(STEPS[why])}</span>
    </Button>
  );
}

/** Its first chat is in the project of `projectId`. */
function ModelRow({ form, provider, views, projectId }: { form: NewAgent; provider: ProviderId; views: readonly ProviderView[]; projectId: string }) {
  const view = useProviderView(provider);
  const why = view && view.status !== 'connecting' ? whyNotReady(view) : null;
  if (view && why && !form.model) return <ProviderStep view={view} why={why} />;
  const offered = chatProviders(views).filter((offer) => whyNotReady(offer) === null).map(({ id }) => id);
  return (
    <ModelPicker
      form="field"
      provider={provider}
      choice={form.model ?? NO_CHOICE}
      isNew
      projectId={projectId}
      offers={(id) => id === provider || offered.includes(id)}
      testId="agent-new-model"
      onChange={(choice, chosen) => changeNewAgent({ model: { provider: chosen, model: choice.model, effort: choice.effort } })}
    />
  );
}

/** A row whose control is no field with a label of its own. */
const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="ui-field">
    <span className="ui-field__label" aria-hidden="true">{label}</span>
    <div className="ui-field__control">{children}</div>
  </div>
);

function PermissionRow({ level, provider }: { level: PermissionLevel; provider: ProviderId }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  return (
    <Row label={tr('Uprawnienia')}>
      <SegmentedControl
        wrap
        className="new-agent__levels"
        ariaLabel={tr('Uprawnienia')}
        value={level}
        disabled={asksNobody(agentTransportOf(provider))}
        testId="agent-new-permission"
        options={permissionChoices().map(({ value, label }) => ({ value, label: tr(label), testId: `agent-new-permission-${value}` }))}
        onChange={(next) => void (async () => { if (next !== 'full' || await confirmFullAccess(confirm)) changeNewAgent({ permission: next }); })()}
      />
    </Row>
  );
}

function SkillsRow({ form: { skills: chosen, base }, own }: { form: NewAgent; own: OwnItems | null }) {
  const { tr } = useI18n();
  const labelOf = skillLabels(own?.skills ?? []);
  /** One that the ready agent brings is called as under the button. */
  function nameOf(id: string): string {
    const skill = base?.skills.includes(id) ? starterSkill(id) : undefined;
    return skill && !(own && neededSkill(skill, own) === 'own') ? tr(skill.title) : labelOf(id);
  }
  const left = [...new Set((own?.skills ?? []).filter(({ enabled }) => enabled).map(({ name }) => name))].filter((name) => !chosen.includes(name)).sort();
  return (
    <Row label={tr('Umiejętności')}>
      <div className="new-agent__skills" data-testid="agent-new-skills">
        {chosen.map((name) => (
          <Chip key={name} removeLabel={tr('Usuń: {name}', { name: nameOf(name) })} onRemove={() => changeNewAgent({ skills: chosen.filter((other) => other !== name) })}>{nameOf(name)}</Chip>
        ))}
        {left.length > 0 && (
          <Select value="" aria-label={tr('Umiejętności')} className="new-agent__add" testId="agent-new-skill-add" onChange={(e) => changeNewAgent({ skills: [...chosen, e.target.value] })}>
            <option value="" disabled>{tr('Dodaj…')}</option>
            {left.map((name) => <option key={name} value={name}>{nameOf(name)}</option>)}
          </Select>
        )}
        {left.length === 0 && chosen.length === 0 && <span className="new-agent__quiet">{tr('Nie ma jeszcze umiejętności')}</span>}
      </div>
    </Row>
  );
}

/** So many ready agents stand under the form; the page of all of them has the others. */
const SHOWN_READY = 6;
/** Those a person begins with, one for each kind of work; the others follow in their order. */
const FIRST_READY: readonly string[] = ['code-reviewer', 'bug-hunter', 'page-builder', 'writing-helper', 'organizer', 'researcher'];
const inOrder = [...STARTER_AGENTS].sort((a, b) => rank(a.id) - rank(b.id));
function rank(id: string): number {
  const at = FIRST_READY.indexOf(id);
  return at < 0 ? FIRST_READY.length : at;
}

/** A few ready agents the user does not have yet, the chosen one always among them. */
function readyFor(own: OwnItems, base: string | undefined): readonly StarterAgent[] {
  const free = inOrder.filter((item) => item.id === base || !agentFrom(item, own.agents));
  const few = free.slice(0, SHOWN_READY);
  const chosen = free.find((item) => item.id === base);
  return !chosen || few.includes(chosen) ? few : [...few.slice(0, -1), chosen];
}

function ReadyAgents({ form, own }: { form: NewAgent; own: OwnItems }) {
  const { tr, language } = useI18n();
  const { base } = form;
  const cards = useRef<HTMLDivElement>(null);
  const items = readyFor(own, base?.id);
  function leaveBase(): void {
    // The button that was pressed may go with the chip.
    if (base) cards.current?.querySelector<HTMLElement>(`[data-testid="agent-new-ready-${base.id}"]`)?.focus();
    changeNewAgent(withoutBase(form));
  }
  if (items.length === 0) return null;
  return (
    <section className="new-agent__shelf" aria-labelledby="agent-new-ready">
      <div className="new-agent__shelf-head">
        <h3 id="agent-new-ready" className="new-agent__shelf-title">{tr('Gotowi agenci')}</h3>
        {base && <Chip className="new-agent__base" testId="agent-new-base" removeLabel={tr('Usuń: {name}', { name: tr(base.title) })} onRemove={leaveBase}>{tr('Na podstawie: {name}', { name: tr(base.title) })}</Chip>}
        <Button size="sm" variant="ghost" className="new-agent__all" testId="agent-new-all" onClick={() => openReadyPage('agents')}>{tr('Zobacz wszystkich')}</Button>
      </div>
      <div ref={cards} className="new-agent__cards">
        {items.map((item) => (
          <ItemButton
            key={item.id}
            density="card"
            iconRight={null}
            className={cx('new-agent__card', item.id === base?.id && 'is-selected')}
            aria-pressed={item.id === base?.id}
            media={<ReadyMedia item={item} />}
            title={tr(item.title)}
            description={<Lines>{tr(item.job)}</Lines>}
            testId={`agent-new-ready-${item.id}`}
            onClick={() => (item.id === base?.id ? leaveBase() : changeNewAgent(withBase(form, item, language)))}
          />
        ))}
      </div>
    </section>
  );
}

function NewAgentForm({ form, projectId }: { form: NewAgent; projectId: string }) {
  const { tr, language } = useI18n();
  const settings = useStore((st) => st.s.settings);
  const views = useProviderViews() ?? [];
  const own = useOwnItems(projectId);
  const freeName = useFreeName(form.face);
  const isMaking = useNewAgent((s) => s.isMaking);
  const failure = useNewAgent((s) => s.failure);
  const isAsked = useNewAgent((s) => s.isAsked);
  const isInFront = useIsChatInFront();
  const page = useRef<HTMLDivElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const [isMore, setMore] = useState(() => hasMore(form));
  // Behind a file or another page a field takes no focus, so this waits until the page is in front.
  useEffect(() => {
    if (!isAsked || !isInFront) return;
    useNewAgent.setState({ isAsked: false });
    const write = () => name.current?.focus();
    if (frameNow().over) revealWork(write);
    else write();
  }, [isAsked, isInFront]);
  // What had the focus may go, as a chip with its cross: the keys of the page go on working.
  useEffect(() => { if (isInFront && document.activeElement === document.body) page.current?.focus({ preventScroll: true }); });

  // The button may stand at the lower edge of the page, with the reason out of sight under it.
  useEffect(() => { if (failure) page.current?.querySelector('[data-testid="agent-new-failure"]')?.scrollIntoView({ block: 'nearest' }); }, [failure]);

  const { base } = form;
  const provider = form.model?.provider ?? usualProvider(views, settings.defaultProvider);
  const level = levelOn(agentTransportOf(provider), form.permission ?? agentModeSettingsOf(settings).defaultPermission);
  const item = base ? STARTER_AGENTS.find(({ id }) => id === base.id) : undefined;
  // Under a name the user has one of their own, the agent takes that.
  const newSkills = form.skills.flatMap((id) => (base?.skills.includes(id) ? starterSkill(id) ?? [] : [])).filter((skill) => !own || neededSkill(skill, own) === 'new');
  const brings = newSkills.length > 0 ? tr('Doda też umiejętności: {names}', { names: newSkills.map((skill) => tr(skill.title)).join(', ') }) : undefined;

  function create(): void {
    const taken = (own?.agents ?? []).filter(({ scope }) => scope === 'unimux').map(agentName);
    void createAgent(projectId, { displayName: displayNameOf(form.name, freeName, []), provider, item, skills: newSkills, taken, views, language });
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>): void {
    // A list or a dialog that is open over the page has its own keys.
    if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!isMaking) leaveNewAgent();
    } else if (matchesShortcut('modal.save', e.nativeEvent)) {
      e.preventDefault();
      create();
    }
  }

  return (
    // It takes the focus of a click beside the fields, so that Escape works there too.
    <div ref={page} className="new-agent-page" tabIndex={-1} onKeyDown={onKeyDown}>
      <form
        className="new-agent"
        aria-labelledby="agent-new-title"
        data-testid="agent-new"
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <PageHead as="h2" className="new-agent__head" title={tr('Nowy agent')} titleId="agent-new-title" close={{ onClose: leaveNewAgent, disabled: isMaking, testId: 'agent-new-close' }} />
        <div className="new-agent__form">
          <div className="new-agent__look" inert={isMaking}>
            <AgentAvatar agent={{ provider, builtin: false, face: form.face, color: form.color }} size="xl" isLive />
            <FacePicker face={form.face} color={form.color} onFace={(face) => changeNewAgent({ face })} onColor={(color) => changeNewAgent({ color })} />
          </div>
          <Field label={tr('Nazwa')}>
            <Input ref={name} value={form.name} onChange={(value) => changeNewAgent({ name: value })} placeholder={freeName} maxLength={MAX_TYPED_NAME} readOnly={isMaking} testId="agent-new-name" />
          </Field>
          <Field label={tr('W czym ma pomagać?')}>
            <Textarea autoGrow rows={2} maxRows={6} value={form.purpose} onChange={(purpose) => changeNewAgent({ purpose })} placeholder={tr('Np. sprawdza moje zmiany, zanim zrobię commit')} readOnly={isMaking} testId="agent-new-purpose" />
          </Field>
          <div inert={isMaking}><ModelRow form={form} provider={provider} views={views} projectId={projectId} /></div>
          <div className="new-agent__foot" data-keeps-clear="">
            <MoreToggle isOpen={isMore} body="agent-new-more" disabled={isMaking} testId="agent-new-more-toggle" onToggle={() => setMore(!isMore)} />
            {!isMore && level === 'full' && <Chip tone="warning" testId="agent-new-full">{tr('Pełny dostęp')}</Chip>}
            {isMore && (
              <div id="agent-new-more" className="new-agent__more" inert={isMaking}>
                <PermissionRow level={level} provider={provider} />
                <SkillsRow form={form} own={own} />
                <Field label={tr('Osobne instrukcje')}>
                  <Textarea autoGrow rows={3} maxRows={12} value={form.instructions} onChange={(instructions) => changeNewAgent({ instructions })} testId="agent-new-instructions" />
                </Field>
              </div>
            )}
            <div className={cx('new-agent__create', isMore && 'is-under-more')}>
              <Button type="submit" variant="primary" size="lg" loading={isMaking} keepsFocus testId="agent-new-create">{tr('Utwórz agenta')}</Button>
            </div>
          </div>
          {/* Under the button, so that it stays where it is for the next try. */}
          {failure && <Callout tone="danger" testId="agent-new-failure">{tr(failureText(failure))}</Callout>}
          <div className="new-agent__quiet new-agent__brings">{brings && <span title={brings} data-testid="agent-new-brings">{brings}</span>}</div>
        </div>
        {own && <div inert={isMaking} className="new-agent__ready"><ReadyAgents form={form} own={own} /></div>}
      </form>
    </div>
  );
}

export function NewAgentPage() {
  const projectId = useAgentUi((ui) => ui.newAgentIn);
  const form = useNewAgent((s) => s.form);
  return projectId !== null && form ? <NewAgentForm key={projectId} form={form} projectId={projectId} /> : null;
}
