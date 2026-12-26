/** The ready skills: the gallery offers them, and some ready agents need one. */
import type { MessageKey } from '../../../../shared/i18n';
import type { StarterSkill } from '../types';
import bugReport from './skills/bug-report.md?raw';
import codeReviewMethod from './skills/code-review-method.md?raw';
import commitMessage from './skills/commit-message.md?raw';
import releaseChecklist from './skills/release-checklist.md?raw';
import skillWriting from './skills/skill-writing.md?raw';
import testDesign from './skills/test-design.md?raw';
import { readStarterFile } from './starterFile';

function skill(raw: string, title: MessageKey, about: MessageKey): StarterSkill {
  const { name, description } = readStarterFile(raw);
  return { kind: 'skill', id: name, title, about, description, text: raw.replaceAll('\r\n', '\n') };
}

export const STARTER_SKILLS: readonly StarterSkill[] = [
  skill(codeReviewMethod, 'Metoda przeglądu kodu', 'Kolejne przejścia przeglądu i sposób na odróżnienie problemu od szumu.'),
  skill(testDesign, 'Dobór testów', 'Które przypadki warto sprawdzić testem, a które nie.'),
  skill(bugReport, 'Zgłoszenie błędu', 'Opis błędu, z którym ktoś inny może od razu zacząć pracę.'),
  skill(commitMessage, 'Commity i ich opisy', 'Podział pracy na commity i wiadomości, które mówią, po co jest zmiana.'),
  skill(releaseChecklist, 'Lista kontrolna wydania', 'Co sprawdzić przed wydaniem wersji, w trakcie i po publikacji.'),
  skill(skillWriting, 'Pisanie umiejętności', 'Jak zamienić powtarzaną instrukcję w umiejętność, którą agent wczyta we właściwej chwili.'),
];

/** Of a skill that an agent of the gallery names. */
export const starterSkill = (name: string): StarterSkill | undefined => STARTER_SKILLS.find((skill) => skill.id === name);
