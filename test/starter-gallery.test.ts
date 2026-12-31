// The content of the gallery: every item is what the editors of the app would save, and is there in every language.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_FACES, FACE_COLORS } from '../src/shared/agentFaces';
import { translate, type MessageKey } from '../src/shared/i18n';
import { LANGUAGES, type Language } from '../src/shared/languages';
import { normalizeWorkflow } from '../src/shared/workflows';
import { jobOf, faceColor, startersOf } from '../src/renderer/src/agent/agentFace';
import { formProblems, formFromEntry } from '../src/renderer/src/catalog/agentForm';
import { ICONS } from '../src/renderer/src/ui/icons/registry';
import type { AgentDefinition, AgentEntry } from '../src/shared/catalog';

interface Item { id: string; title: string; about: string }
interface Agent extends Item { category: string; description: string; instructions: string; skills: string[]; face: string; color: string; job: MessageKey; starters: MessageKey[] }
interface Skill extends Item { category: string; icon: string; description: string; text: string }
interface Prompt extends Item { texts: Record<string, string> }
interface FlowStep { id: string; kind: string; outputs?: string; expr?: string; thenSteps?: FlowStep[]; elseSteps?: FlowStep[] }
interface Flow extends Item {
  flow: { inputs: { name: string; about: string }[]; steps: FlowStep[]; texts: Record<string, Record<string, { title: string; text?: string }>> };
}
interface Content {
  STARTER_SKILLS: Skill[]; STARTER_PROMPTS: Prompt[]; STARTER_WORKFLOWS: Flow[];
}

/** Outside the node TypeScript project, so it is imported through a computed path. */
const src = '../src/renderer/src/';
const { STARTER_SKILLS, STARTER_PROMPTS, STARTER_WORKFLOWS } = await import(/* @vite-ignore */ `${src}starterGallery/content/index`) as Content;
const { STARTER_AGENTS } = await import(/* @vite-ignore */ `${src}starterGallery/content/agents`) as { STARTER_AGENTS: Agent[] };
const { starterSkill } = await import(/* @vite-ignore */ `${src}starterGallery/content/skills`) as { starterSkill: (name: string) => Skill | undefined };
const { emptyAgent, newAgentDefinition, withBase } = await import(/* @vite-ignore */ `${src}catalog/newAgent`);
const { addedAgent, workflowDraft } = await import(/* @vite-ignore */ `${src}starterGallery/drafts`);
const { workflowFromForm, formFromWorkflow } = await import(/* @vite-ignore */ `${src}routines/workflowForm`);

/** What the page of a new agent writes for a card nobody changed. */
const agentDefinition = (item: Agent, provider: string, language: Language): AgentDefinition => (
  newAgentDefinition(withBase(emptyAgent({ face: 'cat', color: '#dda68c' }), item, language), { fileName: item.id, displayName: item.title, provider, item, language })
);

const CONTENT = join(__dirname, '../src/renderer/src/starterGallery/content');
const files = (folder: string): string[] => readdirSync(join(CONTENT, folder)).map((file) => file.replace(/\.md$/, '')).sort();
const all = [...STARTER_AGENTS, ...STARTER_SKILLS, ...STARTER_PROMPTS, ...STARTER_WORKFLOWS];
const languages = LANGUAGES.map(({ code }) => code);
/** Every step, those of the branches too. */
const everyStep = (steps: FlowStep[]): FlowStep[] => steps.flatMap((step) => [step, ...everyStep(step.thenSteps ?? []), ...everyStep(step.elseSteps ?? [])]);
const variables = (text: string): string[] => [...text.matchAll(/\{\{([^}]+)\}\}/g)].map((match) => match[1]).sort();

describe('the content of the gallery', () => {
  it('shows every file, once', () => {
    expect(STARTER_AGENTS.map(({ id }) => id).sort()).toEqual(files('agents'));
    expect(STARTER_SKILLS.map(({ id }) => id).sort()).toEqual(files('skills'));
    for (const items of [STARTER_AGENTS, STARTER_SKILLS, STARTER_PROMPTS, STARTER_WORKFLOWS]) expect(new Set(items.map(({ id }) => id)).size).toBe(items.length);
    expect(new Set(all.map(({ title }) => title)).size).toBe(all.length);
  });

  it('never promises that data stays here: what an agent reads goes to its model', () => {
    const texts = [...STARTER_AGENTS.map(({ id, instructions }) => [id, instructions]), ...STARTER_SKILLS.map(({ id, text }) => [id, text])];
    for (const [id, text] of texts) expect(text, id).not.toMatch(/stays? (?:on|in) (?:this|the|your) (?:computer|machine)|no data anywhere|never leaves?\b/i);
    for (const id of ['spending-checker', 'sheet-cleanup']) expect(texts.find((item) => item[0] === id)![1]).toMatch(/goes to the model you run on/);
  });

  it('puts every ready agent and skill into a group, and gives no two skills the same picture', () => {
    // Every group has something to show in both tabs, but for the one of each that the other does not have.
    const kinds = (items: readonly { category: string }[]) => [...new Set(items.map(({ category }) => category))];
    expect([STARTER_AGENTS.length, STARTER_SKILLS.length]).toEqual([20, 24]);
    expect(kinds(STARTER_AGENTS)).toEqual(['code', 'pages', 'texts', 'data', 'everyday']);
    expect(kinds(STARTER_SKILLS)).toEqual(['code', 'pages', 'texts', 'data', 'work']);
    const groups = (items: readonly { id: string; category: string }[]) => Object.fromEntries(items.map(({ id, category }) => [id, category]));
    expect(groups(STARTER_AGENTS)).toMatchObject({ 'code-reviewer': 'code', 'writing-helper': 'texts', 'dashboard-builder': 'data', organizer: 'everyday' });
    expect(groups(STARTER_SKILLS)).toMatchObject({ 'code-review-method': 'code', 'skill-writing': 'work' });
    expect(new Set(STARTER_SKILLS.map(({ icon }) => icon)).size).toBe(STARTER_SKILLS.length);
    for (const { icon } of STARTER_SKILLS) expect(Object.keys(ICONS)).toContain(icon);
  });

  it('has a title and one line for every item', () => {
    for (const { title, about } of all) {
      expect(title.length, title).toBeLessThanOrEqual(40);
      for (const language of languages) expect(translate(language, about as never).length, about).toBeLessThanOrEqual(150);
    }
  });

  it('has agents that the agent editor would save: they leave the level to the user, and name only skills of the gallery', () => {
    for (const item of STARTER_AGENTS) {
      const def = agentDefinition(item, 'codex', 'en');
      const form = formFromEntry({ agentRef: `unimux:${item.id}`, scope: 'unimux', def } as AgentEntry, { provider: 'claude', permission: 'auto' });
      expect(def.unimux!.permission).toBeNull();
      expect(formProblems(form, []), item.id).toEqual([]);
      expect(form).toMatchObject({ name: item.id, provider: 'codex', permission: 'auto', model: '', claudeModel: '', tools: '' });
      expect(form.instructions).toBe(item.instructions);
      expect(item.instructions.length, item.id).toBeGreaterThan(2000);
      expect(item.instructions.length, item.id).toBeLessThan(3500);
      expect(item.instructions).toMatch(/answer (?:in the language of the user|the user in theirs)/i);
      for (const name of item.skills) expect(starterSkill(name), `${item.id}: ${name}`).toBeDefined();
    }
  });

  it('gives every agent a face of its own, a job and three first tasks that fit in every language', () => {
    const looks = STARTER_AGENTS.map(({ face, color }) => `${face} ${color}`);
    expect(new Set([...looks, ...Object.values(BUILT_IN_FACES).map(({ face, tint }) => `${face} ${FACE_COLORS[tint - 1]}`)]).size).toBe(looks.length + Object.keys(BUILT_IN_FACES).length);
    for (const item of STARTER_AGENTS) {
      for (const language of languages) {
        const { unimux } = agentDefinition(item, 'claude', language);
        const face = unimux!;
        expect(face).toMatchObject({ displayName: item.title, icon: item.face, color: item.color, title: translate(language, item.job), starters: item.starters.map((text) => translate(language, text)) });
        expect(face.color, item.id).toBe(faceColor(face.color, null, item.id));
        expect(face.starters).toHaveLength(3);
        expect([jobOf(face.title, ''), startersOf(face.starters)], `${item.id} ${language}`).toEqual([face.title, face.starters]);
      }
    }
  });

  it('counts only an agent of the user that has nothing the card does not show', () => {
    const item = STARTER_AGENTS[0];
    const def = agentDefinition(item, 'codex', 'en');
    const entry = (part: Partial<AgentDefinition> = {}, scope = 'unimux') => ({ agentRef: 'unimux:mine', scope, def: { ...def, ...part } }) as AgentEntry;
    expect(addedAgent(item, [entry()])).toBeDefined();
    expect(addedAgent(item, [entry({}, 'user')])).toBeDefined();
    const more = [{ mcpServers: ['db'] }, { subagents: ['x'] }, { strictMcp: true }].map((own) => entry({ unimux: { ...def.unimux!, ...own } }));
    for (const other of [entry({}, 'project'), entry({ tools: ['Bash'] }), ...more]) expect(addedAgent(item, [other])).toBeUndefined();
  });

  it('has skills whose front names their folder and says when to use them', () => {
    for (const { id, text, description } of STARTER_SKILLS) {
      expect(text.startsWith(`---\nname: ${id}\ndescription: `), id).toBe(true);
      expect(description).toContain('Use when');
      expect(description.length).toBeLessThanOrEqual(1024);
      // Read whole each time it is used, so short; and long enough to say more than an agent knows already.
      expect(text.length, id).toBeGreaterThan(2400);
      expect(text.length, id).toBeLessThan(3500);
    }
  });

  it('has prompts in every language, with a variable in each where one has it', () => {
    for (const { id, texts } of STARTER_PROMPTS) {
      expect(Object.keys(texts).sort(), id).toEqual([...languages].sort());
      expect(new Set(Object.values(texts)).size, id).toBe(languages.length);
      for (const text of Object.values(texts)) {
        expect(text.length, id).toBeGreaterThan(300);
        expect(variables(text).length, id).toBe(variables(texts.pl).length);
        // One word, or the library shows the braces as text.
        for (const name of variables(text)) expect(name).toMatch(/^[\p{L}_][\p{L}\p{N}_]*$/u);
      }
    }
  });

  it('has workflows that the workflow editor would save, in every language', () => {
    for (const item of STARTER_WORKFLOWS) {
      for (const language of languages) {
        const draft = workflowDraft(item, language, 'builtin:claude', 'Name', 'p1');
        const saved = { ...draft, id: 'w1' };
        expect(normalizeWorkflow(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
        expect(workflowFromForm(formFromWorkflow(draft), draft)).toEqual({ workflow: draft });
        expect(draft.trigger).toBe('manual');
      }
    }
  });

  it('has workflow steps that say something and use only what is known by then', () => {
    for (const { id, flow } of STARTER_WORKFLOWS) {
      const steps = everyStep(flow.steps);
      expect(steps.some(({ kind }) => kind === 'approval'), id).toBe(true);
      for (const { about } of flow.inputs) expect(translate('en', about as never), id).not.toBe(about);
      expect(Object.keys(flow.texts).sort(), id).toEqual([...languages].sort());
      for (const texts of Object.values(flow.texts)) {
        const known = new Set(flow.inputs.map(({ name }) => name));
        expect(Object.keys(texts)).toEqual(steps.map((step) => step.id));
        for (const step of steps) {
          const { title, text = '' } = texts[step.id];
          expect(['prompt', 'condition', 'approval', 'notify', 'branch']).toContain(step.kind);
          expect(title.length, step.id).toBeGreaterThan(0);
          if (step.kind !== 'condition' && step.kind !== 'branch') expect(text.length, step.id).toBeGreaterThan(30);
          expect(variables(text), `${id} ${step.id}`).toEqual(variables(flow.texts.pl[step.id].text ?? ''));
          for (const name of variables(text)) expect(known, `${id} ${step.id}`).toContain(name);
          if (step.expr) expect(known).toContain(step.expr.replace('not ', '').split(' ')[0]);
          for (const line of step.outputs?.split('\n') ?? []) {
            const [name, type] = line.split(': ');
            // The text names each answer, so the agent knows what goes into it.
            expect(text, `${id} ${step.id}`).toContain(name.replace('?', ''));
            expect(['text', 'int', 'yes/no']).toContain(type);
            if (!name.endsWith('?')) known.add(name);
          }
        }
      }
    }
  });

  it('has a question to the user behind a step that was told to stop, and says so when a review found nothing', () => {
    const { flow } = STARTER_WORKFLOWS.find(({ id }) => id === 'plan-approve-build')!;
    const at = flow.steps.findIndex(({ id }) => id === 'build');
    expect(flow.steps[at].outputs).toContain('finished: yes/no');
    const [halted, check] = flow.steps.slice(at + 1);
    expect(halted).toMatchObject({ kind: 'branch', expr: 'not finished' });
    expect(halted.thenSteps![0].kind).toBe('approval');
    for (const texts of Object.values(flow.texts)) for (const id of [halted.thenSteps![0].id, check.id]) expect(variables(texts[id].text!)).toContain('report');
    const review = STARTER_WORKFLOWS.find(({ id }) => id === 'review-before-commit')!;
    expect(review.flow.steps[1].elseSteps!.map(({ kind }) => kind)).toEqual(['notify']);
    // It is about what is not committed, which a worktree does not have.
    expect(workflowDraft(review, 'en', 'builtin:claude', 'Name', 'p1').inProjectFolder).toBe(true);
  });

  it('gives the app the workflows that its own check reads (unimux-routines, starter_workflows.rs)', async () => {
    const drafts = STARTER_WORKFLOWS.map((item) => ({ ...workflowDraft(item, 'en', 'builtin:claude', item.id, 'p1'), id: item.id }));
    await expect(`${JSON.stringify(drafts, null, 2)}\n`).toMatchFileSnapshot('fixtures/starter-workflows.json');
  });

  it('has no long dashes, no line that ends in spaces and no Windows line ends', () => {
    const texts = [
      ...['agents', 'skills'].flatMap((folder) => readdirSync(join(CONTENT, folder)).map((file) => join(CONTENT, folder, file))),
      ...['agents.ts', 'skills.ts', 'prompts.ts', 'workflows.ts', 'index.ts'].map((file) => join(CONTENT, file)),
    ].map((file) => readFileSync(file, 'utf8'));
    for (const text of texts) expect(text).not.toMatch(/[\u2013\u2014]|[ \t]\n/);
  });
});
