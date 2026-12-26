/** The list of skills, and what the page and the editor do with one. */
import { useCallback, useEffect, useState } from 'react';
import type { CatalogErrorCode, CatalogProblem, CatalogResult } from '../../../shared/catalog';
import type { MessageKey } from '../../../shared/i18n';
import { providerDisplayName } from '../../../shared/providers';
import type { SkillEntry } from '../../../shared/skills';
import { tr } from '../i18n';
import { getS, toast } from '../store';
import type { ConfirmOptions } from '../ui/ConfirmDialog';
import { moveToBin, request } from './agentActions';
import { ERRORS, problemText } from './problemText';
import { missingCopies } from './skillsView';
import { readAgentNames } from './useAgentNames';

export const SKILL_ERRORS: Record<CatalogErrorCode, MessageKey> = {
  ...ERRORS,
  invalid: 'Nie zapisano umiejętności, bo plik SKILL.md jest nieprawidłowy.',
  exists: 'Umiejętność o tej nazwie już istnieje',
  readOnly: 'Tej umiejętności nie można zmienić.',
  io: 'Nie udało się odczytać ani zapisać plików umiejętności.',
};

export const saySkillError = (code: CatalogErrorCode): void => toast(tr(SKILL_ERRORS[code]), 'error');

/** `problemText` where a skill is not like an agent. */
export function skillProblemText(problem: CatalogProblem): string {
  const { code, detail } = problem;
  if (code === 'nameMismatch') return tr('Nazwa w pliku ({detail}) różni się od nazwy folderu. Zmień jedną z nich.', { detail });
  if (code === 'duplicateName') return tr('Jest też wyłączona umiejętność o tej nazwie: {detail}', { detail });
  if (code === 'notReadByProvider') return tr('Agent z tą umiejętnością działa na {detail}. Ten dostawca sam jej nie czyta, więc agent dostaje ścieżkę do pliku.', { detail: providerDisplayName(detail, getS().settings) });
  return problemText(problem);
}

/** The skills of the user and of the project, in step with their files; `null` until the first answer. */
export function useSkills(projectId: string | null): { skills: SkillEntry[] | null; failed: boolean; reload: () => void } {
  const [state, setState] = useState<{ skills: SkillEntry[] | null; failed: boolean }>({ skills: null, failed: false });
  const [reads, setReads] = useState(0);
  useEffect(() => {
    /** An older answer that comes late is dropped. */
    let lastRead = 0;
    const read = () => {
      const id = ++lastRead;
      window.mc.skills.list(projectId ?? undefined).then(
        (skills) => { if (id === lastRead) setState({ skills, failed: false }); },
        // The skills last read stay when the app does not answer.
        () => { if (id === lastRead) setState((now) => ({ ...now, failed: true })); },
      );
    };
    read();
    const off = window.mc.on('skills:changed', read);
    return () => {
      lastRead++;
      off();
    };
  }, [projectId, reads]);
  const reload = useCallback(() => setReads((n) => n + 1), []);
  // Until the new project answered, the skills of the one before are not its own.
  const skills = state.skills?.filter((skill) => skill.projectId === null || skill.projectId === projectId) ?? null;
  return { skills, failed: state.failed, reload };
}

/** Runs a change; one that worked shows through `skills:changed`. */
export async function applyToSkill<T>(call: () => Promise<CatalogResult<T>>): Promise<({ ok: true } & T) | null> {
  const result = await request(call);
  if (result.ok) return result;
  saySkillError(result.code);
  return null;
}

/** Names the providers whose copy could not be written: a change brings the copies up to date, so right after one a missing copy failed. */
export function sayFailedCopies(skill: SkillEntry): void {
  const providers = missingCopies(skill).flatMap((copy) => copy.providers).map((id) => providerDisplayName(id, getS().settings));
  if (providers.length > 0) toast(tr('Nie udało się zapisać kopii tej umiejętności dla {providers}. Otwórz ją, żeby spróbować ponownie.', { providers: providers.join(', ') }), 'error');
}

/** Turns a skill on or off. */
export async function setSkillEnabled({ skillRef }: SkillEntry, isEnabled: boolean): Promise<void> {
  if (!await applyToSkill(() => window.mc.skills.setEnabled(skillRef, isEnabled)) || !isEnabled) return;
  const now = await request(() => window.mc.skills.read(skillRef));
  if (now.ok) sayFailedCopies(now.entry);
}

/** Moves the folder of a skill to the bin, once the user agreed; whether it is gone. `name`: what the user knows it by. */
export async function removeSkill(skill: SkillEntry, name: string, confirm: (options: ConfirmOptions) => Promise<boolean>): Promise<boolean> {
  const folder = skill.path.replace(/[\\/][^\\/]*$/, '');
  const agents = await readAgentNames(skill.usedBy);
  const isWanted = await confirm({
    title: tr('Usunąć umiejętność {name}?', { name }),
    message: [
      tr('Folder {path} trafi do kosza ze wszystkimi plikami.', { path: folder }),
      ...(agents.length > 0 ? [tr('Korzystają z niej agenci: {agents}.', { agents: [...new Set(agents)].join(', ') })] : []),
    ].join(' '),
    confirmLabel: tr('Usuń'),
    tone: 'danger',
  });
  if (!isWanted) return false;
  const result = await moveToBin(folder, confirm, (isForGood) => window.mc.skills.remove(skill.skillRef, skill.hash, isForGood));
  if (result && !result.ok) saySkillError(result.code);
  return result?.ok ?? false;
}
