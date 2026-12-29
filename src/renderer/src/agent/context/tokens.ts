/** A count of tokens in a few characters, as the language writes it: "15,4 tys.", "1 Mio.". */
export const shortTokens = (count: number, language: string): string => new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(count);
