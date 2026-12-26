/** What the user already has of what the gallery offers, in step with the app. */
import { useEffect, useState } from 'react';
import type { AgentEntry } from '../../../shared/catalog';
import type { SkillEntry } from '../../../shared/skills';
import { bodyOf } from '../catalog/skillsView';
import { STARTER_SKILLS } from './content/skills';
import type { StarterSkill } from './types';

export interface OwnSkill { entry: SkillEntry; text: string }

export interface OwnItems {
  agents: readonly AgentEntry[];
  skills: readonly SkillEntry[];
  /** Those that may be a skill of the gallery, with their text. */
  skillTexts: readonly OwnSkill[];
}

const maybeOurs = (entry: SkillEntry): boolean => STARTER_SKILLS.some((item) => item.id === entry.name);

/** Their instructions of a skill under the name of a ready one, with what they were read of; `null` when they cannot be read. */
type OwnTexts = Readonly<Record<string, { hash: string; body: string | null }>>;

/**
 * The ready skills the user does not have yet, on or off: neither the same thing under any name, nor one with other words in
 * its head. What only has the name of a ready one is another skill. No agent is told about one that a link leads out of its project.
 */
export function useReadySkills(skills: readonly SkillEntry[]): StarterSkill[] {
  const own = skills.filter(({ problems }) => problems.every(({ code }) => code !== 'leadsOutside'));
  const isSame = (item: StarterSkill) => own.some(({ description }) => description === item.description);
  const namesakes = own.filter(({ scope, name }) => scope === 'user' && STARTER_SKILLS.some((item) => item.id === name && !isSame(item)));
  const [texts, setTexts] = useState<OwnTexts>({});
  useEffect(() => {
    let isLive = true;
    for (const { skillRef, hash } of namesakes) {
      if (texts[skillRef]?.hash === hash) continue;
      const note = (body: string | null) => { if (isLive) setTexts((now) => ({ ...now, [skillRef]: { hash, body } })); };
      window.mc.skills.read(skillRef).then((file) => note(file.ok ? bodyOf(file.text) : null), () => note(null));
    }
    return () => { isLive = false; };
  }, [namesakes.map(({ skillRef, hash }) => `${skillRef} ${hash}`).join()]);
  return STARTER_SKILLS.filter((item) => {
    if (isSame(item)) return false;
    const namesake = namesakes.find(({ name }) => name === item.id);
    if (!namesake) return true;
    const read = texts[namesake.skillRef];
    // Until it was read it may be the same.
    return read?.hash === namesake.hash && read.body !== bodyOf(item.text);
  });
}

async function readSkills(projectId: string | null): Promise<Pick<OwnItems, 'skills' | 'skillTexts'>> {
  const skills = await window.mc.skills.list(projectId ?? undefined);
  const read = await Promise.all(skills.filter(maybeOurs).map(async (entry): Promise<OwnSkill[]> => {
    const file = await window.mc.skills.read(entry.skillRef).catch(() => null);
    return file?.ok ? [{ entry, text: file.text }] : [];
  }));
  return { skills, skillTexts: read.flat() };
}

/** `null` until everything was read once; a part that cannot be read counts as empty, because the app checks every name again when it writes. */
export function useOwnItems(projectId: string | null): OwnItems | null {
  const [state, setState] = useState<{ projectId: string | null; own: Partial<OwnItems> }>({ projectId, own: {} });
  useEffect(() => {
    let isLive = true;
    /** The later of two reads wins. */
    const reader = <T extends Partial<OwnItems>>(read: () => Promise<T>, none: T) => {
      let last = 0;
      return () => {
        const id = ++last;
        const note = (part: T) => { if (isLive && id === last) setState((now) => ({ projectId, own: { ...(now.projectId === projectId ? now.own : {}), ...part } })); };
        read().then(note, () => note(none));
      };
    };
    const agents = reader(async () => ({ agents: await window.mc.catalog.list(projectId ?? undefined) }), { agents: [] });
    const skills = reader(() => readSkills(projectId), { skills: [], skillTexts: [] });
    for (const read of [agents, skills]) read();
    const offs = [window.mc.on('catalog:changed', agents), window.mc.on('skills:changed', skills)];
    return () => {
      isLive = false;
      for (const off of offs) off();
    };
  }, [projectId]);
  const { agents, skills, skillTexts } = state.projectId === projectId ? state.own : {};
  return agents && skills && skillTexts ? { agents, skills, skillTexts } : null;
}

/** What an agent of the gallery finds under the name of a skill it needs. */
export type NeededSkill = 'new' | 'same' | 'own' | 'disabled';
export function neededSkill(item: StarterSkill, own: OwnItems): NeededSkill {
  const entry = own.skills.find(({ scope, name }) => scope === 'user' && name === item.id);
  if (!entry) return 'new';
  if (!entry.enabled) return 'disabled';
  return own.skillTexts.some((skill) => skill.entry === entry && skill.text.trim() === item.text.trim()) ? 'same' : 'own';
}
