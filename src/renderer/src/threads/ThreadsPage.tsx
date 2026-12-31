/** The page of all threads (a lazy chunk): one field to give work away, and under it what became of it. */
import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { homeOf } from '../../../shared/agentGroups';
import type { ChatThread } from '../../../shared/chat';
import { isListEmpty, isUnseen, letters, saidAt } from '../../../shared/chatList';
import type { MessageKey } from '../../../shared/i18n';
import { oldThreads, threadSections, type ThreadSections } from '../../../shared/threadPage';
import { createProject } from '../actions';
import { AgentAvatar } from '../agent/AgentAvatar';
import { moodOf, useAllAgents, useIsListComplete } from '../agent/agentDirectory';
import { archiveThread, archiveThreads, openThreadOnPage, useAgent } from '../agent/agentUi';
import { offerUndo } from '../agent/archiveUndo';
import { useAllChannels } from '../agent/channelIndex';
import { FirstSendRequest } from '../agent/ChatWelcome';
import { faceMark, useSaid } from '../agent/ChatRows';
import { Composer } from '../agent/Composer';
import { composerFieldOf } from '../agent/composerField';
import { PAGE_DRAFT, useComposerContent, type DraftThread } from '../agent/composerContent';
import { useDoing } from '../agent/helpers';
import { ListRow } from '../agent/ListRow';
import '../agent/mainHost';
import { openAgentChoice } from '../agent/newChatMenu';
import { NoAgentsYet } from '../agent/NoAgentsYet';
import { leavePageThread } from '../agent/PageWay';
import { ProjectChoice } from '../agent/ProjectChip';
import { useQuestions } from '../agent/needsFeed';
import { initThreadIndex, useIndexState, useThreads } from '../agent/threadIndex';
import { useThreadTitle } from '../agent/threadMarks';
import { archiveItem, passOnItems, removeItem } from '../agent/threadMenu';
import { useAgentLooks } from '../catalog/agentLooks';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { Button } from '../ui/Button';
import { openMenu } from '../ui/ContextMenu';
import { hasModalLayer } from '../ui/layers';
import { PageFrame, type PageState } from '../ui/PageFrame';
import { PanelList } from '../ui/Panel';
import type { MenuItem } from '../ui/types';
import { useWaitClock } from '../waitClock';
import { giveWork, pageDraft, takeBack, usePageBox } from './pageBox';
import './threadsPage.css';

const MAX_DONE = 10;

function ThreadRow({ thread, hasProjects, now }: { thread: ChatThread; hasProjects: boolean; now: number }) {
  const { tr } = useI18n();
  const agent = useAgent(thread.agentRef, thread.provider);
  const title = useThreadTitle()(thread);
  const said = useSaid()(thread, [], useQuestions().get(thread.id));
  const { word } = useDoing(thread);
  const project = useStore((st) => st.s.projects.find((p) => p.id === thread.projectId)?.name);
  const isOpen = useStore((st) => st.ui.pageThread === thread.id);
  const isWorking = said?.state === 'working';
  const mood = moodOf([thread], agent);
  const line = isWorking ? { text: 'text' in word ? word.text : tr(word.key, word.params) } : said && { text: said.words, tone: said.tone };
  return (
    <ListRow
      testId={`threads-row-${thread.id}`}
      media={<AgentAvatar agent={agent} mood={mood} size="list" mark={faceMark(said)} />}
      name={title}
      mark={[agent.name, ...(hasProjects && project ? [project] : [])].join(' · ')}
      about={title}
      line={line}
      at={saidAt(thread)}
      now={now}
      asks={said?.tone === 'attention'}
      unread={letters(thread)}
      isUnseen={isUnseen(thread)}
      isWorking={isWorking}
      hasWorkingFace={mood === 'working'}
      selected={isOpen}
      onClick={() => openThreadOnPage(thread.id)}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, [...passOnItems(thread), archiveItem(thread), removeItem(thread)]);
      }}
    />
  );
}

function Section({ label, threads, now, children }: { label: MessageKey; threads: readonly ChatThread[]; now: number; children?: ReactNode }) {
  const { tr } = useI18n();
  const hasProjects = useStore((st) => st.s.projects.length > 1);
  if (threads.length === 0) return null;
  return (
    <section className="threads-page__part">
      <h2 className="threads-page__name">{tr(label)}</h2>
      <PanelList ariaLabel={tr(label)} onPage>
        {threads.map((thread) => <ThreadRow key={thread.id} thread={thread} hasProjects={hasProjects} now={now} />)}
      </PanelList>
      {children}
    </section>
  );
}

/** What waits for the user stands first; the archive is one line until somebody asks for it. */
function Sections({ sections: { needsYou, working, queued, done, archived }, now }: { sections: ThreadSections; now: number }) {
  const { tr } = useI18n();
  const [shown, setShown] = useState(MAX_DONE);
  const [shownOld, setShownOld] = useState(0);
  const hasProjects = useStore((st) => st.s.projects.length > 1);
  const isOpen = shownOld > 0;
  return (
    <>
      <Section label="Czeka na Ciebie" threads={needsYou} now={now} />
      <Section label="Pracuje" threads={working} now={now} />
      <Section label="W kolejce" threads={queued} now={now} />
      <Section label="Gotowe" threads={done.slice(0, shown)} now={now}>
        {done.length > shown && <Button variant="ghost" size="sm" className="threads-page__more" testId="threads-more" onClick={() => setShown(shown + 3 * MAX_DONE)}>{tr('Pokaż więcej')}</Button>}
      </Section>
      {archived.length > 0 && (
        <section className="threads-page__part">
          <Button
            variant="ghost" size="sm" icon={isOpen ? 'chevron-down' : 'chevron-right'} className="threads-page__more" aria-expanded={isOpen} testId="threads-archive"
            onClick={() => setShownOld(isOpen ? 0 : 3 * MAX_DONE)}
          >
            {tr('Archiwum ({count})', { count: archived.length })}
          </Button>
          {isOpen && (
            <PanelList ariaLabel={tr('Archiwum ({count})', { count: archived.length })} onPage>
              {archived.slice(0, shownOld).map((thread) => <ThreadRow key={thread.id} thread={thread} hasProjects={hasProjects} now={now} />)}
            </PanelList>
          )}
          {isOpen && archived.length > shownOld && <Button variant="ghost" size="sm" className="threads-page__more" testId="threads-archive-more" onClick={() => setShownOld(shownOld + 3 * MAX_DONE)}>{tr('Pokaż więcej')}</Button>}
        </section>
      )}
    </>
  );
}

function AgentChoice({ agentRef }: { agentRef: string }) {
  const { tr } = useI18n();
  const agent = useAgent(agentRef);
  const { starting = false, due = false } = useComposerContent(PAGE_DRAFT);
  return (
    <Button
      variant="ghost" size="sm" iconRight="chevron-down" className="threads-box__agent" aria-haspopup="menu" aria-label={`${agent.name}. ${tr('Wybierz agenta')}`}
      disabled={starting || due} testId="threads-box-agent"
      onClick={(e) => void openAgentChoice(e.currentTarget, agentRef, (chosen) => {
        usePageBox.setState({ agentRef: chosen });
        composerFieldOf(PAGE_DRAFT)?.focus();
      })}
    >
      <span className="threads-box__who"><AgentAvatar agent={agent} size="xs" /><span className="threads-box__name">{agent.name}</span></span>
    </Button>
  );
}

function Box({ draft }: { draft: DraftThread }) {
  const { tr } = useI18n();
  const { provider } = useAgent(draft.agentRef);
  const projectName = useStore((st) => st.s.projects.find((p) => p.id === draft.projectId)?.name ?? '');
  const given = usePageBox((box) => box.given);
  // An agent of a project works nowhere else.
  const isFixed = homeOf(draft.agentRef) !== undefined;
  useEffect(() => { if (!hasModalLayer()) composerFieldOf(PAGE_DRAFT)?.focus(); }, []);
  return (
    <div className="threads-box" data-testid="threads-box">
      <Composer
        threadId={null}
        draft={draft}
        onFirstSend={(input, onOpen) => giveWork(draft, input, onOpen)}
        onPage={{
          placeholder: tr('Co jest do zrobienia?'),
          chips: (
            <div className="threads-box__chips">
              <AgentChoice agentRef={draft.agentRef} />
              {isFixed ? <span className="threads-box__project">{projectName}</span>
                : <ProjectChoice contentKey={PAGE_DRAFT} projectId={draft.projectId} name={projectName} onPick={(projectId) => usePageBox.setState({ projectId })} />}
            </div>
          ),
        }}
      />
      <FirstSendRequest agentRef={draft.agentRef} provider={provider} composerKey={PAGE_DRAFT} hasMessage />
      <div className="threads-box__given" role="status" data-testid="threads-given">
        {given && (
          <>
            <span className="threads-box__told">{tr('Przekazano: {name}', { name: given.name })}</span>
            <Button variant="link" size="sm" testId="threads-given-open" onClick={() => openThreadOnPage(given.threadId)}>{tr('Otwórz')}</Button>
            {given.canUndo && (
              <Button
                variant="link" size="sm" testId="threads-given-undo"
                onClick={() => {
                  void takeBack(given);
                  composerFieldOf(PAGE_DRAFT)?.focus();
                }}
              >
                {tr('Cofnij')}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Escape and what happens to the thread close the chat beside the page. */
function usePageThread(threads: readonly ChatThread[]): void {
  const open = useStore((st) => st.ui.pageThread);
  const isGone = open !== null && !threads.some((t) => t.id === open);
  useEffect(() => { if (isGone) leavePageThread(); }, [isGone]);
  useEffect(() => {
    if (open === null) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || hasModalLayer() || (e.target as Element | null)?.closest?.('[data-ui-own-escape]')) return;
      e.preventDefault();
      leavePageThread();
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="threads-row-${open}"]`)?.focus());
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
}

export function ThreadsPage() {
  const { tr } = useI18n();
  const now = useWaitClock(true);
  const all = useThreads({ includeArchived: true });
  const questions = useQuestions();
  // One whose agent asks in a dialog waits for the user as well.
  const threads = useMemo(() => all.map((t) => (questions.has(t.id) ? { ...t, needsYou: true } : t)), [all, questions]);
  const channels = useAllChannels();
  const agents = useAllAgents();
  const isRead = useIsListComplete();
  const indexState = useIndexState();
  const { agentRef, projectId } = usePageBox();
  const hasProject = useStore((st) => st.s.projects.length > 0);
  useStore((st) => st.s.activeProjectId);
  const sections = useMemo(() => threadSections(threads, channels), [threads, channels]);
  const old = oldThreads(sections, now);
  useAgentLooks(threads);
  usePageThread(threads);
  const read = (): void => { initThreadIndex().catch(() => undefined); };
  useEffect(read, []);

  const isEmpty = isListEmpty({ agents, threads, channels });
  const draft = isEmpty ? null : pageDraft({ agentRef, projectId });
  const state: PageState | null = !hasProject ? { kind: 'noProject', title: tr('Wybierz folder, w którym mają pracować agenci'), action: { label: tr('Otwórz folder'), onClick: () => void createProject() } }
    : indexState === 'failed' ? { kind: 'error', onRetry: read }
      : indexState !== 'read' || !isRead ? { kind: 'loading' } : null;

  async function tidy(): Promise<void> {
    const ids = old.map(({ id }) => id);
    if (await archiveThreads(ids)) offerUndo(() => { for (const id of ids) void archiveThread(id, false); });
  }
  const more: MenuItem[] = [{ id: 'tidy', label: tr('Zarchiwizuj gotowe starsze niż 7 dni'), icon: 'archive', disabled: old.length === 0, testId: 'threads-tidy', onSelect: () => void tidy() }];

  return (
    <PageFrame
      className="threads-page"
      title={tr(state || isEmpty ? 'Wątki' : 'Zleć pracę i wróć po odpowiedź.')}
      more={state || threads.length === 0 ? undefined : more}
      moreTestId="threads-page-more"
      state={state}
      testId="threads-page"
    >
      {isEmpty ? <NoAgentsYet /> : draft && <Box draft={draft} />}
      <Sections sections={sections} now={now} />
    </PageFrame>
  );
}
