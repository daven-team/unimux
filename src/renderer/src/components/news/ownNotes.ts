/// <reference path="../../virtual-news.d.ts" />
import type { Language } from '../../../../shared/languages';

export interface OwnNotes { version: string; notes: string; language: Language }

const files: Record<Language, () => Promise<{ default: { version: string; notes: string } }>> = {
  pl: () => import('virtual:mc-news/pl'),
  en: () => import('virtual:mc-news/en'),
  de: () => import('virtual:mc-news/de'),
  es: () => import('virtual:mc-news/es'),
  fr: () => import('virtual:mc-news/fr'),
  pt: () => import('virtual:mc-news/pt'),
};

/** The notes this version brings along: in `language`, else in English. */
export async function loadOwnNotes(language: Language): Promise<OwnNotes> {
  const own = (await files[language]()).default;
  if (own.notes || language === 'en') return { ...own, language };
  return { ...(await files.en()).default, language: 'en' };
}
