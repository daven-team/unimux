/** What the agent catalog says went wrong, in the language of the app. */
import type { CatalogErrorCode, CatalogProblem, ProblemCode } from '../../../shared/catalog';
import type { MessageKey } from '../../../shared/i18n';
import { tr } from '../i18n';
import { DESCRIPTION_PROBLEM, NAME_PROBLEM, TAKEN_PROBLEM } from './agentForm';

const PROBLEMS: Record<ProblemCode, MessageKey> = {
  invalidFrontmatter: 'Nie można odczytać pliku: {detail}',
  nameMismatch: 'Nazwa w pliku ({detail}) różni się od nazwy pliku. Liczy się nazwa pliku.',
  nameFormat: NAME_PROBLEM,
  descriptionLength: DESCRIPTION_PROBLEM,
  unknownProvider: 'Nieznany dostawca: {detail}',
  unknownSkill: 'Nie znaleziono umiejętności: {detail}',
  unknownMcpServer: 'Nie znaleziono własnych narzędzi: {detail}',
  unknownSubagent: 'Nie znaleziono subagenta: {detail}',
  badPermission: 'Nieznany poziom uprawnień: {detail}. Agent pyta o zgodę.',
  badEffort: 'Nieznany poziom wysiłku: {detail}. Agent użyje domyślnego.',
  fullIgnoredInProject: 'Agent zapisany w projekcie nie dostaje pełnego dostępu ani więcej uprawnień niż Twoje domyślne.',
  notReadByProvider: 'Ten dostawca tego nie czyta: {detail}',
  tooLarge: 'Plik jest za duży ({detail} B)',
  duplicateName: 'Ta nazwa się powtarza: {detail}',
  leadsOutside: 'Link w folderze projektu prowadzi poza projekt, więc unimux nie mówi agentom o tej umiejętności: {detail}',
};

export function problemText({ code, field, detail }: CatalogProblem): string {
  if (code === 'invalidFrontmatter' && field) return tr('Zła wartość pola {field}: {detail}', { field, detail });
  return tr(PROBLEMS[code], { detail });
}

export const ERRORS: Record<CatalogErrorCode, MessageKey> = {
  conflict: 'Plik zmienił się poza unimux.',
  invalid: 'Nie zapisano agenta, bo jego dane są nieprawidłowe.',
  exists: TAKEN_PROBLEM,
  notFound: 'Nie ma już tego pliku albo folderu.',
  readOnly: 'Tego agenta nie można zmienić.',
  busy: 'Inny program używa tego pliku. Spróbuj ponownie.',
  io: 'Nie udało się odczytać ani zapisać pliku agenta.',
  noBin: 'Nie udało się przenieść do kosza.',
};
