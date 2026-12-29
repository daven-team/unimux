// What becomes of the page of a new agent: the face, the names and the file.
import { describe, expect, it } from 'vitest';
import { FACE_COLORS, FACE_IDS } from '../src/shared/agentFaces';
import { parseAgentRef, type AgentDefinition } from '../src/shared/catalog';
import { formFromEntry, formProblems } from '../src/renderer/src/catalog/agentForm';

/** Outside the node TypeScript project, so it is imported through a computed path. */
const src = '../src/renderer/src/';
const { freeLook, emptyAgent, inLanguage, withBase, withoutBase, hasMore, displayNameOf, fileNameOf, skillNameOf, newAgentDefinition } = await import(/* @vite-ignore */ `${src}catalog/newAgent`);
const { STARTER_AGENTS } = await import(/* @vite-ignore */ `${src}starterGallery/content/agents`);
const { addedAgent } = await import(/* @vite-ignore */ `${src}starterGallery/drafts`);

const LOOK = { face: 'owl', color: FACE_COLORS[0] };
const form = (part: object = {}) => ({ ...emptyAgent(LOOK), ...part });
const definition = (part: object = {}, parts: object = {}): AgentDefinition => newAgentDefinition(form(part), { fileName: 'sowa', displayName: 'Sowa', provider: 'codex', language: 'pl', ...parts });
const starter = (id: string) => STARTER_AGENTS.find((item: { id: string }) => item.id === id);
/** Whether the editor of agents would save it. */
const problems = (def: AgentDefinition) => formProblems(formFromEntry({ agentRef: `unimux:${def.name}`, scope: 'unimux', def } as never, { provider: 'claude', permission: 'ask' }), []);

describe('the name of the file', () => {
  it.each([
    ['reviewer', 'reviewer'], ['Łódź: przegląd!', 'lodz-przeglad'], ['Miś', 'mis'], ['Größe & Straße', 'grosse-strasse'], ['Ærø 2', 'aero-2'],
    ['🦉', 'agent'], ['Сова', 'agent'], ['   ', 'agent'], ['- a - ', 'a'], ['con', 'agent-con'],
  ])('%s is %s', (name, file) => {
    expect(fileNameOf(name, [])).toBe(file);
    expect(parseAgentRef(`unimux:${file}`)).not.toBeNull();
  });

  it('is never longer than a name may be, also with a number, and never one that is taken', () => {
    const long = fileNameOf('Ab '.repeat(70), []);
    expect(long).toHaveLength(64);
    expect(parseAgentRef(`unimux:${long}`)).not.toBeNull();
    const next = fileNameOf('a'.repeat(200), ['a'.repeat(64)]);
    expect([next.length, next.endsWith('-2')]).toEqual([64, true]);
    expect(fileNameOf('Reviewer', ['reviewer', 'reviewer-2'])).toBe('reviewer-3');
  });

  it('names the folder of a skill by what was typed, and by a free word of ours when no letter can stay', () => {
    expect(['Łódź: testy!', ' ', 'Проверка', 'con'].map((typed) => skillNameOf(typed, ['skill', 'lodz-testy']))).toEqual(['lodz-testy', '', 'skill-2', 'skill-con']);
  });
});

describe('the name people read', () => {
  it('is what was typed, on one line and not longer than the list shows', () => {
    expect(displayNameOf('  Mój \n recenzent ', 'Sowa', [])).toBe('Mój recenzent');
    expect([...displayNameOf('🦉'.repeat(200), 'Sowa', [])]).toHaveLength(60);
  });

  it('is that of the face when nothing was typed, with a number when an agent has it', () => {
    expect([displayNameOf(' ', 'Sowa', []), displayNameOf('', 'Sowa', ['Sowa']), displayNameOf('', 'Sowa', ['Sowa', 'Sowa 2'])]).toEqual(['Sowa', 'Sowa 2', 'Sowa 3']);
  });
});

describe('the look a new agent starts with', () => {
  it('is a face and a colour that no agent of the list has', () => {
    const agents = FACE_IDS.slice(0, 7).map((face, i) => ({ face, color: FACE_COLORS[i] }));
    for (const chance of [0, 0.5, 0.999]) expect(freeLook(agents, () => chance)).toEqual({ face: FACE_IDS[7], color: expect.toBeOneOf(FACE_COLORS.slice(7)) });
  });

  it('is a pair nobody has when every face is in use, and any one when all are', () => {
    const all = FACE_IDS.flatMap((face) => FACE_COLORS.map((color) => ({ face, color })));
    expect(freeLook(all.slice(1), () => 0.7)).toEqual(all[0]);
    expect(all).toContainEqual(freeLook(all, () => 1));
  });
});

describe('the agent that is written', () => {
  it('is a valid one from an empty page, and names no model and no level', () => {
    const def = definition();
    expect(problems(def)).toEqual([]);
    expect(def).toMatchObject({ name: 'sowa', description: 'Sowa', instructions: '', model: null, tools: null });
    expect(def.unimux).toMatchObject({ displayName: 'Sowa', icon: 'owl', color: FACE_COLORS[0], provider: 'codex', model: null, effort: null, permission: null, title: null, skills: [], starters: [] });
  });

  it('takes the sentence as its description and its instructions', () => {
    const purpose = `Sprawdza moje zmiany.\n\n${'Bardzo dokładnie. '.repeat(100)}`;
    const def = definition({ purpose });
    expect(def.instructions).toBe(purpose.trim());
    expect(def.description).toMatch(/^Sprawdza moje zmiany\. Bardzo/);
    expect([...def.description].length).toBeLessThanOrEqual(1024);
    expect(problems(def)).toEqual([]);
  });

  it('is only described by the sentence when it has instructions of its own', () => {
    expect(definition({ purpose: 'Pilnuje testów', instructions: ' Uruchom testy. ' })).toMatchObject({ description: 'Pilnuje testów', instructions: 'Uruchom testy.' });
  });

  it('has a model only when the user chose one: Claude in its own key, any other in the block of unimux', () => {
    const chosen = (provider: string) => definition({ model: { provider, model: 'm1', effort: 'high' } });
    expect(chosen('claude')).toMatchObject({ model: 'm1', unimux: { provider: 'claude', model: null, effort: 'high' } });
    expect(chosen('codex')).toMatchObject({ model: null, unimux: { provider: 'codex', model: 'm1', effort: 'high' } });
  });

  it('has the level the user chose', () => {
    expect(definition({ permission: 'full' }).unimux!.permission).toBe('full');
  });
});

describe('an agent made from a ready one', () => {
  const item = starter('code-reviewer');
  const filled = withBase(form({ skills: ['mine'] }), item, 'pl');
  const parts = { item, fileName: 'recenzent-kodu', displayName: 'Recenzent kodu' };

  it('fills the page with what the card brings', () => {
    expect(filled).toMatchObject({ name: 'Recenzent kodu', purpose: 'Znajduje prawdziwe problemy w zmianach', face: item.face, color: item.color, skills: ['mine', ...item.skills], instructions: '' });
  });

  it('is the ready agent as it is while nobody changed its purpose, with the level of the user', () => {
    const def = newAgentDefinition(filled, { ...parts, provider: 'claude', language: 'pl' });
    expect(def).toMatchObject({ description: item.description, instructions: item.instructions });
    expect(def.unimux).toMatchObject({ title: filled.purpose, permission: null });
    expect(def.unimux!.starters).toHaveLength(3);
    // Earlier builds wrote the level `ask` into it.
    for (const permission of [null, 'ask']) expect(addedAgent(item, [{ scope: 'unimux', def: { ...def, unimux: { ...def.unimux!, permission, skills: item.skills } } } as never])).toBeDefined();
    expect(addedAgent(item, [{ scope: 'unimux', def: { ...def, unimux: { ...def.unimux!, permission: 'full', skills: item.skills } } } as never])).toBeUndefined();
  });

  it('keeps its instructions and adds the changed purpose at their end', () => {
    const def = newAgentDefinition({ ...filled, purpose: 'Patrz tylko na SQL' }, { ...parts, provider: 'claude', language: 'pl' });
    expect(def.instructions).toBe(`${item.instructions}\n\nOd użytkownika: Patrz tylko na SQL`);
    expect(def.description).toBe('Patrz tylko na SQL');
    expect(def.unimux!.title).toBeNull();
  });

  it('says in another language what nobody changed', () => {
    const english = inLanguage(filled, item, 'en');
    expect(english).toMatchObject({ name: 'Code reviewer', skills: filled.skills, face: item.face, base: { name: 'Code reviewer', purpose: english.purpose } });
    expect(english).toEqual(withBase(form({ skills: ['mine'] }), item, 'en'));
    expect(inLanguage(english, item, 'pl')).toEqual(filled);
    expect(newAgentDefinition(english, { ...parts, provider: 'claude', language: 'en' }).unimux!.title).toBe(english.purpose);
    // Its words and the field that was emptied are the user's.
    expect(inLanguage({ ...filled, name: 'Hania', purpose: '' }, item, 'en')).toMatchObject({ name: 'Hania', purpose: '' });
    expect([inLanguage(filled, item, 'pl'), inLanguage(filled, starter('organizer'), 'en'), inLanguage(filled, undefined, 'en')].every((same) => same === filled)).toBe(true);
    expect(withoutBase(english)).toEqual(form({ skills: ['mine'] }));
  });

  it('is marked with where its texts came from', () => {
    const from = (made: object, more: object = {}) => newAgentDefinition(made, { fileName: 'a', displayName: 'A', provider: 'claude', language: 'pl', ...more }).unimux!.from;
    expect([from(filled, parts), from({ ...filled, name: 'Hania' }, parts), from(form()), from(form({ name: ' ' })), from(form({ name: 'Hania' }))]).toEqual(['code-reviewer', 'code-reviewer', 'face', 'face', undefined]);
  });

  it('takes back what it filled when the user takes it away, and leaves what they wrote', () => {
    expect(withoutBase(filled)).toEqual(form({ skills: ['mine'] }));
    expect(withoutBase({ ...filled, purpose: 'moje', face: 'bear' })).toMatchObject({ name: '', purpose: 'moje', face: 'bear', color: item.color });
    const other = withBase(filled, starter('organizer'), 'pl');
    expect([other.name, other.skills]).toEqual(['Organizator', ['mine']]);
  });

  it('never takes the words of the user, and gives back the look they chose, also after a second card', () => {
    const typed = form({ name: 'Hania', purpose: 'Pilnuje umów z klientami', face: 'bear', color: FACE_COLORS[4] });
    const taken = withBase(typed, item, 'pl');
    expect(taken).toMatchObject({ name: 'Hania', purpose: 'Pilnuje umów z klientami', face: item.face, color: item.color });
    expect(newAgentDefinition(taken, { ...parts, provider: 'claude', language: 'pl' }).instructions).toBe(`${item.instructions}\n\nOd użytkownika: Pilnuje umów z klientami`);
    expect(withoutBase(taken)).toEqual(typed);
    expect(withoutBase(withBase(taken, starter('organizer'), 'pl'))).toEqual(typed);
    // The same words as those of the card are still the user's.
    expect(withoutBase(withBase(form({ name: 'Recenzent kodu' }), item, 'pl')).name).toBe('Recenzent kodu');
  });

  it('asks again for full access, and keeps any other level', () => {
    expect(withBase(form({ permission: 'full' }), item, 'pl').permission).toBeNull();
    expect(withBase(form({ permission: 'auto' }), item, 'pl').permission).toBe('auto');
  });

  it('has more to show only when the user set something there', () => {
    expect([form(), filled, form({ permission: 'auto' }), form({ instructions: 'x' }), withBase(form(), item, 'pl')].map(hasMore)).toEqual([false, true, true, true, false]);
  });
});

describe('the ready agents', () => {
  it('are eight, with the two for everybody among the first four', () => {
    const ids = STARTER_AGENTS.map(({ id }: { id: string }) => id);
    expect(ids).toHaveLength(8);
    expect(ids.slice(0, 4)).toEqual(['code-reviewer', 'organizer', 'bug-hunter', 'writing-helper']);
    expect(ids).not.toContain('security-reader');
    expect(ids).not.toContain('refactoring-planner');
  });
});
