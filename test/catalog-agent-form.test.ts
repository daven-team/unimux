import { describe, expect, it } from 'vitest';
import {
  agentModel, copyName, definitionFromForm, formFromEntry, formProblems, permissionOptions, purposeOf, refForForm, skillNotes, STARTERS_PROBLEM, withModel, withProvider, withPurpose, type AgentForm,
} from '../src/renderer/src/catalog/agentForm';
import type { AgentDefinition, AgentEntry, UnimuxAgentFields } from '../src/shared/catalog';
import { parseSkillRef, type SkillEntry } from '../src/shared/skills';

const DEFAULTS = { provider: 'claude', permission: 'ask' } as const;
const F: AgentForm = formFromEntry(null, DEFAULTS);
const fields = (o: Partial<UnimuxAgentFields> = {}): UnimuxAgentFields => ({
  provider: null, model: null, effort: null, permission: null, skills: [], mcpServers: [], icon: null, color: null, displayName: null, title: null, starters: [], subagents: [], strictMcp: null, extra: {}, ...o,
});
const def = (o: Partial<AgentDefinition> = {}): AgentDefinition => ({
  name: 'a', description: 'd', tools: null, model: null, color: null, instructions: 'Do it.\n', unimux: null, extra: {}, ...o,
});
const entry = (d: AgentDefinition, o: Partial<AgentEntry> = {}): AgentEntry => ({
  agentRef: `unimux:${d.name}`, scope: 'unimux', projectId: null, path: `C:/d/${d.name}.md`, hash: 'h', def: d, readByClaude: false, problems: [], editable: true, ...o,
});

describe('agent form', () => {
  it('a new form defaults to unimux scope and the default provider', () => {
    const f = formFromEntry(null, { provider: 'codex', permission: 'ask' });
    expect([f.scope, f.provider, f.permission]).toEqual(['unimux', 'codex', 'ask']);
  });
  it('flags name, description and taken names', () => {
    const f = { ...formFromEntry(null, { provider: 'claude', permission: 'ask' }), name: 'Reviewer', description: '' };
    expect(formProblems(f, [])).toEqual(['Nazwa: małe litery, cyfry i myślniki (do 64 znaków)', 'Opis: od 1 do 1024 znaków']);
    expect(formProblems({ ...f, name: 'reviewer', description: 'x' }, ['reviewer'])).toEqual(['Agent o tej nazwie już istnieje']);
    expect(formProblems({ ...f, name: 'a'.repeat(65), description: ' \n' }, [])).toHaveLength(2);
    expect(formProblems({ ...f, name: 'a', description: '\u{1f600}'.repeat(1024) }, [])).toEqual([]);
  });
  it('keeps unknown frontmatter keys of the base', () => {
    const base = { name: 'a', description: 'd', instructions: '', extra: { permissionMode: 'plan' } } as unknown as AgentDefinition;
    expect(definitionFromForm(formFromEntry({ def: base } as AgentEntry, DEFAULTS), base).extra).toEqual({ permissionMode: 'plan' });
  });
  it('project scope never offers full access, nor more than the default', () => {
    expect((['ask', 'auto', 'full'] as const).map((fallback) => permissionOptions('project', fallback))).toEqual([['ask'], ['ask', 'auto'], ['ask', 'auto']]);
    expect(permissionOptions('unimux', 'ask')).toEqual(['ask', 'auto', 'full']);
  });
  it('refs follow the scope', () => {
    expect(refForForm({ ...F, name: 'r', scope: 'project' }, 'p1')).toBe('project:p1:r');
    expect(refForForm({ ...F, name: 'r' }, 'p1')).toBe('unimux:r');
  });

  it.each([
    ['a plain Claude Code file', def({ tools: ['Read', 'Bash(git log:*, git diff:*)'], model: 'sonnet', color: 'blue' })],
    ['a file without tools', def({ tools: [] })],
    ['a block with one switch that is off', def({ unimux: fields({ strictMcp: false }) })],
    ['a tool rule that no text can hold', def({ tools: ['Read, Write'] })],
    ['a full unimux block', def({
      model: 'sonnet',
      unimux: fields({
        provider: 'codex', model: 'gpt-5', effort: 'high', permission: 'auto', skills: ['x'], mcpServers: ['github'], icon: 'shield', color: '#8fb8ff', displayName: 'Kept as it is', title: 'Reviews', starters: [' a  b ', '', 'c', 'd', 'e'],
        subagents: ['b'], strictMcp: false, from: 'code-reviewer', extra: { budget: { usd: 5 } },
      }),
    })],
  ])('an unchanged form changes nothing in %s', (_, d) => {
    expect(definitionFromForm(formFromEntry(entry(d), DEFAULTS), d, DEFAULTS)).toEqual(d);
  });
  it('keeps the picture of an earlier build in the file when something else is saved', () => {
    const d = def({ unimux: fields({ icon: 'database' }) });
    expect(definitionFromForm({ ...formFromEntry(entry(d), DEFAULTS), description: 'new' }, d, DEFAULTS).unimux?.icon).toBe('database');
  });
  it('leaves out of the file what it left to the settings, until the user chooses', () => {
    const d = def();
    const wide = { provider: 'claude', permission: 'full' } as const;
    const form = formFromEntry(entry(d, { scope: 'project', agentRef: 'project:p:a' }), wide);
    expect(form.permission).toBe('auto');
    expect(definitionFromForm({ ...form, description: 'new' }, d, wide)).toEqual({ ...d, description: 'new' });
    expect(definitionFromForm({ ...form, permission: 'ask' }, d, wide).unimux).toEqual(fields({ permission: 'ask' }));
    // A copy out of the project does not get wider than the original was.
    expect(definitionFromForm({ ...form, scope: 'unimux' }, d, wide).unimux?.permission).toBe('auto');
  });
  it('takes up to three first tasks, one in a line, and reads any line a file has', () => {
    const typed = { ...F, name: 'n', description: 'd', displayName: ' Reviewer ', title: ' ', starters: 'one\n\n  two  \n' };
    expect(formProblems(typed, [])).toEqual([]);
    expect(definitionFromForm(typed, null, DEFAULTS).unimux).toMatchObject({ displayName: 'Reviewer', title: null, starters: ['one', 'two'] });
    for (const starters of ['1\n2\n3\n4', 'x'.repeat(161)]) expect(formProblems({ ...typed, starters }, [])).toEqual([STARTERS_PROBLEM]);
    expect(formFromEntry(entry(def({ unimux: fields({ starters: ['two\nlines', 'x'] }) })), DEFAULTS).starters).toBe('two lines\nx');
  });
  it('writes provider and level of a new agent', () => {
    expect(definitionFromForm({ ...F, name: 'n', description: 'd' }, null, DEFAULTS).unimux).toEqual(fields({ provider: 'claude', permission: 'ask' }));
  });
  it('shows what a start would use: capped, and asking for a level nobody knows', () => {
    const at = (permission: string, scope: 'unimux' | 'project') => formFromEntry(entry(def({ unimux: fields({ permission }) }), { scope }), DEFAULTS).permission;
    expect([at('full', 'unimux'), at('full', 'project'), at('root', 'unimux')]).toEqual(['full', 'ask', 'ask']);
    // The file keeps the level that the user's default holds down.
    const d = def({ unimux: fields({ permission: 'auto' }) });
    const form = formFromEntry(entry(d, { scope: 'project', agentRef: 'project:p:a' }), DEFAULTS);
    expect(form.permission).toBe('ask');
    expect(definitionFromForm(form, d, DEFAULTS)).toEqual(d);
    // As every level the user did not touch.
    for (const [permission, scope] of [['full', 'project'], ['root', 'unimux']] as const) {
      const base = def({ unimux: fields({ permission }) });
      const shown = formFromEntry(entry(base, { scope }), DEFAULTS);
      expect(definitionFromForm({ ...shown, description: 'x' }, base, DEFAULTS).unimux?.permission).toBe(permission);
      expect(definitionFromForm({ ...shown, permission: 'auto' }, base, DEFAULTS).unimux?.permission).toBe('auto');
    }
  });
  it('takes the name from the file, not from what it says', () => {
    expect(formFromEntry(entry(def({ name: 'other' }), { agentRef: 'project:p:real' }), DEFAULTS).name).toBe('real');
  });
  it('reads tools at the commas outside parentheses, and [] as none', () => {
    const tools = (text: string) => definitionFromForm({ ...F, tools: text }, null).tools;
    expect([tools(' '), tools('[]'), tools('Read, Bash(a, b),')]).toEqual([null, [], ['Read', 'Bash(a, b)']]);
  });
  it('edits the model that counts for the provider', () => {
    const claude = { ...F, claudeModel: 'inherit', model: 'opus' };
    expect(agentModel(claude)).toBe('opus');
    expect(agentModel({ ...claude, claudeModel: 'sonnet' })).toBe('sonnet');
    expect(withModel(claude, 'haiku')).toMatchObject({ claudeModel: 'haiku', model: '' });
    const codex = withProvider({ ...F, claudeModel: 'sonnet' }, 'codex');
    expect([agentModel(codex), codex.claudeModel]).toEqual(['', 'sonnet']);
    expect(withModel(codex, 'gpt-5')).toMatchObject({ claudeModel: 'sonnet', model: 'gpt-5' });
  });
  it('writes the effort beside the model, and drops both for another provider', () => {
    const base = def({ unimux: fields({ provider: 'codex', model: 'gpt-5', effort: 'high' }) });
    const f = formFromEntry(entry(base), DEFAULTS);
    const effort = (form: AgentForm) => [definitionFromForm(form, base, DEFAULTS).unimux?.model, definitionFromForm(form, base, DEFAULTS).unimux?.effort];
    expect([effort(f), effort(withModel(f, 'gpt-5', 'low')), effort(withModel(f, 'gpt-6')), effort(withProvider(f, 'gemini'))]).toEqual([['gpt-5', 'high'], ['gpt-5', 'low'], ['gpt-6', null], [null, null]]);
  });
  it('changes the one sentence where it was read from, and instructions that said the same', () => {
    const f = { ...F, description: 'Reads diffs', instructions: 'Reads diffs\n' };
    expect(withPurpose(f, ' Reads code ')).toMatchObject({ title: '', description: 'Reads code', instructions: 'Reads code' });
    const titled = { ...f, title: 'Reviewer' };
    expect(purposeOf(titled)).toBe('Reviewer');
    expect(withPurpose(titled, 'Tester')).toMatchObject({ title: 'Tester', description: 'Reads diffs', instructions: 'Reads diffs\n' });
  });
  it('says which chosen skills an agent does not get, or not everywhere', () => {
    const skill = (skillRef: string, o: Partial<SkillEntry> = {}): SkillEntry => {
      const { scope, projectId, name } = parseSkillRef(skillRef)!;
      return { skillRef, scope, projectId: projectId ?? null, name, description: '', path: '', hash: 'h', enabled: true, readBy: ['claude'], mirrors: [], usedBy: [], problems: [], ...o };
    };
    const skills = [
      skill('user:lint'), skill('project:p:lint'), skill('user:off', { enabled: false }), skill('project:p:deploy'),
      skill('project:p:linked', { problems: [{ code: 'leadsOutside', field: null, detail: 'x' }] }), skill('user:ship', { enabled: false }), skill('project:p:ship'),
    ];
    const chosen = ['lint', 'off', 'deploy', 'linked', 'ship', 'far'];
    expect(skillNotes(chosen, skills, false)).toEqual({ off: ['off'], elsewhere: ['far'], outside: ['linked'], onlyHere: ['deploy', 'ship'] });
    expect(skillNotes(chosen, skills, true).onlyHere).toEqual([]);
  });
  it('names a copy', () => {
    expect(copyName('claude', ['claude-2'])).toBe('claude-3');
    expect(copyName('a'.repeat(64), [])).toHaveLength(64);
    expect(copyName('Bad Name', [])).toBe('bad-name-2');
  });
});
