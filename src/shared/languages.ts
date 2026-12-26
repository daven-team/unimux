export const LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'pl', name: 'Polski' },
  { code: 'de', name: 'Deutsch' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'pt', name: 'Português' },
] as const;

export type Language = (typeof LANGUAGES)[number]['code'];

export function isLanguage(value: unknown): value is Language {
  return LANGUAGES.some((language) => language.code === value);
}

/** The language of the system when the app has it; null when the first start has to ask. */
export function systemLanguageOf(locales: readonly string[] = []): Language | null {
  const code = locales[0]?.toLowerCase().split(/[-_]/)[0];
  return isLanguage(code) ? code : null;
}

/** The nearest language the app has: what the first screen speaks. */
export function detectLanguage(locales: readonly string[] = []): Language {
  for (const locale of locales) {
    const code = locale.toLowerCase().split(/[-_]/)[0];
    if (isLanguage(code)) return code;
  }
  return 'en';
}
