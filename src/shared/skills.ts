// Skills (plan 09, contract 7.5): folders with a `SKILL.md` in the user's Claude folder and in the projects, and their copies
// for the CLIs that do not read those folders. The types are the JSON of the Rust crate `unimux-catalog`.
import { parseAgentRef, type CatalogProblem, type CatalogResult } from './catalog';
import type { ProviderId } from './providers';

export type SkillScope = 'user' | 'project';

/** `missing`: not there, or an unchanged copy of an older version; `kept`: modified locally, and the user wants it so. */
export type MirrorStatus = 'inSync' | 'missing' | 'modifiedLocally' | 'kept';

/** The copy of a skill for a CLI that does not read the Claude folder. */
export interface MirrorState {
  provider: ProviderId;
  /** The folder of the copy. Several providers may share it. */
  dir: string;
  status: MirrorStatus;
}

export interface SkillEntry {
  skillRef: string;
  scope: SkillScope;
  projectId: string | null;
  /** The name of the folder. */
  name: string;
  description: string;
  /** The `SKILL.md` file. */
  path: string;
  /** What `save` and `remove` expect back; empty for a file that is too large to read. */
  hash: string;
  /** A disabled skill waits outside the folders the CLIs read. */
  enabled: boolean;
  /** The providers whose CLI loads it, from the Claude folder or from a copy. */
  readBy: ProviderId[];
  mirrors: MirrorState[];
  /** The refs of the agents that name it. */
  usedBy: string[];
  problems: CatalogProblem[];
}

export interface SkillsApi {
  /** The skills of the user, and those of the project; the disabled ones too. */
  list(projectId?: string): Promise<SkillEntry[]>;
  /** `text` is the whole `SKILL.md`. */
  read(skillRef: string): Promise<CatalogResult<{ entry: SkillEntry; text: string }>>;
  /** `expectedHash` is the hash of the entry it was edited from, `null` for a new skill. */
  save(skillRef: string, text: string, expectedHash: string | null): Promise<CatalogResult<{ entry: SkillEntry }>>;
  setEnabled(skillRef: string, enabled: boolean): Promise<CatalogResult<{}>>;
  /** Moves the folder of the skill with everything in it to the bin (`noBin` when that fails), or deletes it for good. */
  remove(skillRef: string, expectedHash: string, isForGood: boolean): Promise<CatalogResult<{}>>;
  /** Copies a skill of the user into the project, under a name of its own. */
  overrideForProject(skillRef: string, projectId: string): Promise<CatalogResult<{ entry: SkillEntry }>>;
  /** Creates a skill in the same scope that builds on this one. */
  extend(skillRef: string, newName: string): Promise<CatalogResult<{ entry: SkillEntry }>>;
  /** `overwrite` writes the skill over its copy (of a disabled skill: removes the copy), `keep` leaves the copy as it is from now on. */
  resolveMirror(skillRef: string, provider: ProviderId, choice: 'overwrite' | 'keep'): Promise<CatalogResult<{}>>;
}

/** The ref as a part of a `data-testid`. */
export const skillRefSlug = (ref: string): string => ref.replaceAll(':', '-');

/** The parts of `user:<name>` or `project:<projectId>:<name>`; `null` for anything else. */
export function parseSkillRef(ref: string): { scope: SkillScope; projectId?: string; name: string } | null {
  const parts = parseAgentRef(ref);
  return parts?.scope === 'user' || parts?.scope === 'project' ? { ...parts, scope: parts.scope } : null;
}
