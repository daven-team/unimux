/** What the gallery offers. The texts of an item are content (`content/`); its title and its line are interface texts. */
import type { FaceId } from '../../../shared/agentFaces';
import type { MessageKey } from '../../../shared/i18n';
import type { Language } from '../../../shared/languages';
import type { PromptId } from './content/prompts';
import type { StarterWorkflow, WorkflowId } from './content/workflows';

export const GALLERY_TABS = ['skills', 'prompts', 'workflows'] as const;
export type GalleryTab = (typeof GALLERY_TABS)[number];

interface StarterBase {
  /** Unique in the gallery; for an agent and a skill also the name of its file. */
  id: string;
  title: MessageKey;
  /** One sentence: what the user gets. */
  about: MessageKey;
}

export interface StarterAgent extends StarterBase {
  kind: 'agent';
  /** For the agents that read the file, in English. */
  description: string;
  instructions: string;
  /** Names of skills of this gallery. */
  skills: readonly string[];
  face: FaceId;
  color: string;
  /** The job in a few words, under the name in the list. */
  job: MessageKey;
  starters: readonly MessageKey[];
}

export interface StarterSkill extends StarterBase {
  kind: 'skill';
  description: string;
  /** The whole SKILL.md. */
  text: string;
}

export interface StarterPrompt extends StarterBase {
  kind: 'prompt';
  id: PromptId;
  texts: Readonly<Record<Language, string>>;
}

export interface StarterFlow extends StarterBase {
  kind: 'workflow';
  id: WorkflowId;
  flow: StarterWorkflow;
}

/** What the page of the gallery shows; the ready agents stand on the page of a new agent. */
export type StarterItem = StarterSkill | StarterPrompt | StarterFlow;
