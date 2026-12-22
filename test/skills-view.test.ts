import { describe, expect, it } from 'vitest';
import { badgesOf, copiesOf, editableSkill, groupSkills, newSkillText, withSkillName } from '../src/renderer/src/catalog/skillsView';
import { parseSkillRef, skillRefSlug, type SkillEntry } from '../src/shared/skills';

const skill = (skillRef: string, o: Partial<SkillEntry> = {}): SkillEntry => {
  const { scope, projectId, name } = parseSkillRef(skillRef)!;
  return { skillRef, scope, projectId: projectId ?? null, name, description: '', path: `/${name}/SKILL.md`, hash: 'h', enabled: true, readBy: ['claude'], mirrors: [], usedBy: [], problems: [], ...o };
};
const USER_LINT = skill('user:lint', { description: 'Runs the linter.' });
const PROJ_DEPLOY = skill('project:p1:deploy', { description: 'Ships a release to staging.' });
const names = (query: string) => groupSkills([USER_LINT, PROJ_DEPLOY], query).map((g) => [g.scope, g.items.map((i) => i.name)]);

describe('skill refs', () => {
  it('gives the parts of a ref and its test id', () => {
    expect(parseSkillRef('user:lint')).toEqual({ scope: 'user', name: 'lint' });
    expect(parseSkillRef('project:a:b:deploy')).toEqual({ scope: 'project', projectId: 'a:b', name: 'deploy' });
    expect(skillRefSlug('project:p1:deploy')).toBe('project-p1-deploy');
  });
  it('rejects what is no skill', () => { for (const r of ['', 'lint', 'user:', 'builtin:claude', 'unimux:a', 'project:p1', 'user:Bad', 'user:../a']) expect(parseSkillRef(r)).toBeNull(); });
});

describe('the list', () => {
  it('groups by scope and filters by name and description', () => {
    expect(names('dep')).toEqual([['project', ['deploy']]]);
    expect(names('LINTER')).toEqual([['user', ['lint']]]);
    expect(names(' ')).toEqual([['project', ['deploy']], ['user', ['lint']]]);
    expect(names('nothing')).toEqual([]);
  });

  it('shows a modified mirror before readers', () => {
    expect(badgesOf({ ...USER_LINT, readBy: ['claude', 'codex'], mirrors: [{ provider: 'codex', dir: 'x', status: 'modifiedLocally' }] }))
      .toEqual([{ provider: 'claude', state: 'reads' }, { provider: 'codex', state: 'modified' }]);
  });
  it('shows the providers without a copy last, and an old copy as one that is read', () => {
    const mirrors: SkillEntry['mirrors'] = [
      { provider: 'grok', dir: 'g', status: 'missing' }, { provider: 'codex', dir: 'x', status: 'missing' }, { provider: 'gemini', dir: 'm', status: 'kept' }, { provider: 'pi', dir: 'p', status: 'inSync' },
    ];
    expect(badgesOf({ ...USER_LINT, readBy: ['claude', 'codex', 'gemini', 'pi'], mirrors }).map((b) => `${b.provider}:${b.state}`))
      .toEqual(['claude:reads', 'codex:reads', 'gemini:kept', 'pi:reads', 'grok:missing']);
  });

  it('names a copy several providers read once, and leaves out the ones that are fine', () => {
    const mirrors: SkillEntry['mirrors'] = [
      { provider: 'codex', dir: 'a', status: 'modifiedLocally' }, { provider: 'pi', dir: 'b', status: 'inSync' }, { provider: 'gemini', dir: 'a', status: 'modifiedLocally' },
    ];
    expect(copiesOf({ ...USER_LINT, mirrors })).toEqual([{ providers: ['codex', 'gemini'], dir: 'a', status: 'modifiedLocally' }]);
  });

  it('offers to edit what unimux can save', () => {
    const problem = (code: SkillEntry['problems'][number]['code']) => [{ code, field: null, detail: '' }];
    expect(editableSkill(USER_LINT)).toBe(true);
    expect(editableSkill({ ...USER_LINT, problems: problem('invalidFrontmatter') })).toBe(true);
    expect(editableSkill({ ...USER_LINT, problems: problem('nameMismatch') })).toBe(false);
    expect(editableSkill({ ...USER_LINT, hash: '' })).toBe(false);
    expect(editableSkill({ ...USER_LINT, skillRef: 'user:Bad Name' })).toBe(false);
  });
});

describe('the text of a skill', () => {
  it('writes a description YAML would trip over as a quoted text', () => {
    expect(newSkillText('lint', ' Use when: "x"\nor y ', 'Run it.')).toBe('---\nname: lint\ndescription: "Use when: \\"x\\"\\nor y"\n---\n\nRun it.\n');
  });
  it('renames only the name in the frontmatter', () => {
    const text = '---\nname: a\ndescription: d\nmeta:\n  name: inner\n---\nname: body\n';
    expect(withSkillName(text, 'b')).toBe(text.replace('name: a', 'name: b'));
    expect(withSkillName('---\ndescription: d\n---\n', 'b')).toBe('---\nname: b\ndescription: d\n---\n');
    expect(withSkillName('no frontmatter', 'b')).toBe('no frontmatter');
  });
});
