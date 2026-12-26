import { describe, expect, it } from 'vitest';
import { changedCopies, copiesOf, descriptionFrom, editableSkill, newSkillText, projectVersionName, realProblems, shownSkills, skillFileOf, withSkillName, writtenIn } from '../src/renderer/src/catalog/skillsView';
import { parseSkillRef, skillRefSlug, type SkillEntry } from '../src/shared/skills';

const skill = (skillRef: string, o: Partial<SkillEntry> = {}): SkillEntry => {
  const { scope, projectId, name } = parseSkillRef(skillRef)!;
  return { skillRef, scope, projectId: projectId ?? null, name, description: '', path: `/${name}/SKILL.md`, hash: 'h', enabled: true, readBy: ['claude'], mirrors: [], usedBy: [], problems: [], ...o };
};
const USER_LINT = skill('user:lint', { description: 'Runs the linter.' });
const PROJ_DEPLOY = skill('project:p1:deploy', { description: 'Ships a release to staging.' });
const names = (query: string) => shownSkills([USER_LINT, PROJ_DEPLOY], query, ({ name, description }) => ({ title: name === 'lint' ? 'Porządki' : name, about: description })).map(({ name }) => name);

describe('skill refs', () => {
  it('gives the parts of a ref and its test id', () => {
    expect(parseSkillRef('user:lint')).toEqual({ scope: 'user', name: 'lint' });
    expect(parseSkillRef('project:a:b:deploy')).toEqual({ scope: 'project', projectId: 'a:b', name: 'deploy' });
    expect(skillRefSlug('project:p1:deploy')).toBe('project-p1-deploy');
  });
  it('rejects what is no skill', () => { for (const r of ['', 'lint', 'user:', 'builtin:claude', 'unimux:a', 'project:p1', 'user:Bad', 'user:../a']) expect(parseSkillRef(r)).toBeNull(); });
});

describe('the list', () => {
  it('has the project first and finds a skill by what its row says and by its own words', () => {
    expect(names('dep')).toEqual(['deploy']);
    expect(names('LINTER')).toEqual(['lint']);
    expect(names('porzadki')).toEqual(['lint']);
    expect(names(' ')).toEqual(['deploy', 'lint']);
    expect(names('nothing')).toEqual([]);
  });

  it('asks a person only about a copy somebody changed and about what does not work', () => {
    const mirrors: SkillEntry['mirrors'] = [{ provider: 'grok', dir: 'g', status: 'missing' }, { provider: 'gemini', dir: 'm', status: 'kept' }, { provider: 'pi', dir: 'p', status: 'modifiedLocally' }];
    expect(changedCopies({ ...USER_LINT, mirrors }).map(({ dir }) => dir)).toEqual(['p']);
    const problems = (['notReadByProvider', 'nameMismatch'] as const).map((code) => ({ code, field: null, detail: '' }));
    expect(realProblems({ ...USER_LINT, problems }).map(({ code }) => code)).toEqual(['nameMismatch']);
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
  it('is described by the first paragraph of what it teaches', () => {
    expect(descriptionFrom('\n# Release\n\nWhen a version\ngoes out.\n\nThen tag it.')).toBe('When a version goes out.');
    expect(descriptionFrom('# Release\nWhen a version goes out.')).toBe('When a version goes out.');
    expect(descriptionFrom('- first\n- second')).toBe('first second');
    expect(descriptionFrom('## Only a heading')).toBe('Only a heading');
    expect(descriptionFrom(' \n\n')).toBe('');
    expect([...descriptionFrom('ż'.repeat(3000))]).toHaveLength(1024);
  });
  it('writes a description YAML would trip over as a quoted text', () => {
    expect(newSkillText('lint', ' Use when: "x"\nor y ', 'Run it.')).toBe('---\nname: lint\ndescription: "Use when: \\"x\\"\\nor y"\n---\n\nRun it.\n');
  });
  it('takes a whole pasted file with its own description and keys', () => {
    expect(skillFileOf('forms', '---\r\nname: pdf\r\ndescription: Fill PDF forms.\r\nlicense: MIT\r\n---\r\n\r\n# PDF\r\n\r\nDo it.')).toBe('---\nname: forms\ndescription: Fill PDF forms.\nlicense: MIT\n---\n\n# PDF\n\nDo it.\n');
    expect(skillFileOf('forms', '---\ndescription: >\n  Fill PDF\n  forms.\n---\nDo it.')).toBe('---\nname: forms\ndescription: >\n  Fill PDF\n  forms.\n---\n\nDo it.\n');
    expect(skillFileOf('forms', '---\nname: pdf\ndescription:\nlicense: MIT\n---\nDo it.')).toBe('---\nname: forms\ndescription: "Do it."\nlicense: MIT\n---\n\nDo it.\n');
    // Two rules are no head.
    expect(skillFileOf('forms', '---\nFirst.\n---\nThen.')).toBe('---\nname: forms\ndescription: "--- First. --- Then."\n---\n\n---\nFirst.\n---\nThen.\n');
    expect([skillFileOf('forms', ' \n'), skillFileOf('forms', '---\nname: pdf\n---\n')]).toEqual([null, null]);
  });
  it('gives back what the user wrote only when the head says nothing else', () => {
    const written = '# Tests\n\nUse when: "testing"\n\nRun it.';
    expect(writtenIn(skillFileOf('a', written)!)).toBe(written);
    expect(writtenIn('---\nname: a\ndescription: Run it.\n---\nRun it.\n')).toBe('Run it.');
    for (const other of ['---\nname: a\ndescription: Other.\n---\nRun it.\n', '---\nname: a\ndescription: Run it.\nlicense: MIT\n---\nRun it.\n', 'Run it.']) expect(writtenIn(other)).toBeNull();
  });
  it('knows the name unimux gives the version for a project', () => {
    // The cases of project_skill_name in unimux-catalog.
    expect(projectVersionName('lint', 'C:\\a\\Zażółć 2_x')).toBe('lint-za-2-x');
    expect(projectVersionName('lint', '/a/ąę/')).toBe('lint-project');
    expect(projectVersionName('a'.repeat(64), '/abc-def')).toBe(`${'a'.repeat(56)}-abc-def`);
    expect(projectVersionName('a'.repeat(64), `/${'b'.repeat(80)}`)).toHaveLength(64);
    expect(projectVersionName(`${'a'.repeat(56)}-abc-def`, '/abc-def')).toBe(`${'a'.repeat(55)}-abc-def`);
  });
  it('renames only the name in the frontmatter', () => {
    const text = '---\nname: a\ndescription: d\nmeta:\n  name: inner\n---\nname: body\n';
    expect(withSkillName(text, 'b')).toBe(text.replace('name: a', 'name: b'));
    expect(withSkillName('---\ndescription: d\n---\n', 'b')).toBe('---\nname: b\ndescription: d\n---\n');
    expect(withSkillName('no frontmatter', 'b')).toBe('no frontmatter');
  });
});
