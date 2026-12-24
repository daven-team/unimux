// The content of the gallery: every item is what the editors of the app would save, and is there in every language.
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { translate } from '../src/shared/i18n';
import { LANGUAGES } from '../src/shared/languages';
import { normalizeWorkflow } from '../src/shared/workflows';
import { formProblems, formFromEntry } from '../src/renderer/src/catalog/agentForm';
import type { AgentEntry } from '../src/shared/catalog';

interface Item { id: string; title: string; about: string }
interface Agent extends Item { description: string; instructions: string; skills: string[] }
interface Skill extends Item { description: string; text: string }
interface Prompt extends Item { texts: Record<string, string> }
interface Flow extends Item {
  flow: { inputs: string[]; steps: { id: string; kind: string; outputs?: string; expr?: string }[]; texts: Record<string, Record<string, { title: string; text?: string }>> };
}
interface Content {
  STARTER_AGENTS: Agent[]; STARTER_SKILLS: Skill[]; STARTER_PROMPTS: Prompt[]; STARTER_WORKFLOWS: Flow[]; starterSkill: (name: string) => Skill | undefined;
}

/** Outside the node TypeScript project, so it is imported through a computed path. */
const src = '../src/renderer/src/';
const { STARTER_AGENTS, STARTER_SKILLS, STARTER_PROMPTS, STARTER_WORKFLOWS, starterSkill } = await import(/* @vite-ignore */ `${src}starterGallery/content/index`) as Content;
const { agentDefinition, workflowDraft } = await import(/* @vite-ignore */ `${src}starterGallery/drafts`);
const { workflowFromForm, formFromWorkflow } = await import(/* @vite-ignore */ `${src}routines/workflowForm`);

const CONTENT = join(__dirname, '../src/renderer/src/starterGallery/content');
const files = (folder: string): string[] => readdirSync(join(CONTENT, folder)).map((file) => file.replace(/\.md$/, '')).sort();
const all = [...STARTER_AGENTS, ...STARTER_SKILLS, ...STARTER_PROMPTS, ...STARTER_WORKFLOWS];
const languages = LANGUAGES.map(({ code }) => code);
const variables = (text: string): string[] => [...text.matchAll(/\{\{([^}]+)\}\}/g)].map((match) => match[1]).sort();

describe('the content of the gallery', () => {
  it('shows every file, once', () => {
    expect(STARTER_AGENTS.map(({ id }) => id).sort()).toEqual(files('agents'));
    expect(STARTER_SKILLS.map(({ id }) => id).sort()).toEqual(files('skills'));
    expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
    expect(new Set(all.map(({ title }) => title)).size).toBe(all.length);
  });

  it('has a title and one line for every item', () => {
    for (const { title, about } of all) {
      expect(title.length, title).toBeLessThanOrEqual(40);
      for (const language of languages) expect(translate(language, about as never).length, about).toBeLessThanOrEqual(150);
    }
  });

  it('has agents that the agent editor would save: they ask, and name only skills of the gallery', () => {
    for (const item of STARTER_AGENTS) {
      const def = agentDefinition(item, item.id, 'codex');
      const form = formFromEntry({ agentRef: `unimux:${item.id}`, scope: 'unimux', def } as AgentEntry, { provider: 'claude', permission: 'full' });
      expect(formProblems(form, []), item.id).toEqual([]);
      expect(form).toMatchObject({ name: item.id, provider: 'codex', permission: 'ask', model: '', claudeModel: '', tools: '' });
      expect(form.instructions).toBe(item.instructions);
      expect(item.instructions.length).toBeGreaterThan(1500);
      expect(item.instructions.length).toBeLessThan(8000);
      expect(item.instructions).toMatch(/answer (?:in the language of the user|the user in theirs)/i);
      for (const name of item.skills) expect(starterSkill(name), `${item.id}: ${name}`).toBeDefined();
    }
  });

  it('has skills whose front names their folder and says when to use them', () => {
    for (const { id, text, description } of STARTER_SKILLS) {
      expect(text.startsWith(`---\nname: ${id}\ndescription: `), id).toBe(true);
      expect(description).toContain('Use when');
      expect(description.length).toBeLessThanOrEqual(1024);
      expect(text.length).toBeLessThan(12000);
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
      expect(flow.steps.some(({ kind }) => kind === 'approval'), id).toBe(true);
      expect(Object.keys(flow.texts).sort(), id).toEqual([...languages].sort());
      for (const texts of Object.values(flow.texts)) {
        const known = new Set(flow.inputs);
        expect(Object.keys(texts)).toEqual(flow.steps.map((step) => step.id));
        for (const step of flow.steps) {
          const { title, text = '' } = texts[step.id];
          expect(['prompt', 'condition', 'approval']).toContain(step.kind);
          expect(title.length, step.id).toBeGreaterThan(0);
          if (step.kind !== 'condition') expect(text.length, step.id).toBeGreaterThan(30);
          expect(variables(text), `${id} ${step.id}`).toEqual(variables(flow.texts.pl[step.id].text ?? ''));
          for (const name of variables(text)) expect(known, `${id} ${step.id}`).toContain(name);
          if (step.expr) expect(known).toContain(step.expr.split(' ')[0]);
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

  it('gives the app the workflows that its own check reads (unimux-routines, starter_workflows.rs)', async () => {
    const drafts = STARTER_WORKFLOWS.map((item) => ({ ...workflowDraft(item, 'en', 'builtin:claude', item.id, 'p1'), id: item.id }));
    await expect(`${JSON.stringify(drafts, null, 2)}\n`).toMatchFileSnapshot('fixtures/starter-workflows.json');
  });

  it('has no long dashes, no line that ends in spaces and no Windows line ends', () => {
    const texts = [
      ...['agents', 'skills'].flatMap((folder) => readdirSync(join(CONTENT, folder)).map((file) => join(CONTENT, folder, file))),
      ...['prompts.ts', 'workflows.ts', 'index.ts'].map((file) => join(CONTENT, file)),
    ].map((file) => readFileSync(file, 'utf8'));
    for (const text of texts) expect(text).not.toMatch(/[\u2013\u2014]|[ \t]\n/);
  });
});
