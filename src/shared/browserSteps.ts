/**
 * What an agent did in the browser beside its chat, in the words of the user. A step comes at the start of what the tool answered
 * (mcp_app/browser.rs), so it is there also when the rest was cut.
 */
import type { BrowserStep } from './browser';
import type { ChatItem } from './chatEvents';
import { callsTool, screenOf, stepRecord } from './control';
import { LABEL_CHARS, type StepLabel } from './labelTypes';
import { maskSecrets, shortText } from './secretMask';

type ToolCall = Extract<ChatItem, { kind: 'toolCall' }>;

export const isBrowserUse = (item: ToolCall): boolean => callsTool(item, 'browser');
/** What the page said, without the line that tells the agent whose words these are. */
export const pageOf = screenOf;

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const masked = (value: unknown): string | undefined => (typeof value === 'string' ? text(maskSecrets(value)) : undefined);

/** What a use of the browser did; `null` while it runs and when nothing came back. */
export function browserStepOf(item: ToolCall): BrowserStep | null {
  if (item.isError || !isBrowserUse(item)) return null;
  const step = stepRecord(item);
  if (!step || typeof step.kind !== 'string' || !Object.hasOwn(WORDS, step.kind)) return null;
  return {
    kind: step.kind as BrowserStep['kind'], site: text(step.site), element: masked(step.element), text: masked(step.text), ...(step.isUnsure === true && { isUnsure: true }),
  };
}

type Words = (step: { site: string; element: string; text: string }) => StepLabel;
const NAMELESS: Partial<Record<BrowserStep['kind'], Words>> = {
  pressed: ({ site }) => ({ key: 'Kliknięto na stronie {site}', params: { site } }),
  typed: ({ site }) => ({ key: 'Wpisano tekst na stronie {site}', params: { site } }),
  chosen: ({ site }) => ({ key: 'Wybrano opcję na stronie {site}', params: { site } }),
};
const UNSURE: Partial<Record<BrowserStep['kind'], Words>> = {
  pressed: ({ site }) => ({ key: 'Kliknięto na stronie {site}, nie wiadomo, czy zadziałało', params: { site } }),
  typed: ({ site }) => ({ key: 'Wpisano tekst na stronie {site}, nie wiadomo, czy dotarł', params: { site } }),
};
const WORDS: Record<BrowserStep['kind'], Words> = {
  opened: ({ site }) => ({ key: 'Otwarto stronę {site}', params: { site } }),
  looked: ({ site }) => ({ key: 'Przeczytano stronę {site}', params: { site } }),
  pictured: ({ site }) => ({ key: 'Zrobiono zdjęcie strony {site}', params: { site } }),
  pressed: ({ site, element }) => ({ key: 'Naciśnięto „{element}” na stronie {site}', params: { site, element } }),
  typed: ({ site, text: typed }) => ({ key: 'Wpisano „{text}” na stronie {site}', params: { site, text: typed } }),
  keyed: ({ site }) => ({ key: 'Naciśnięto klawisz na stronie {site}', params: { site } }),
  chosen: ({ site, text: chosen }) => ({ key: 'Wybrano „{text}” na stronie {site}', params: { site, text: chosen } }),
  scrolled: ({ site }) => ({ key: 'Przewinięto stronę {site}', params: { site } }),
  waited: ({ site }) => ({ key: 'Poczekano na stronę {site}', params: { site } }),
  moved: ({ site }) => ({ key: 'Przejście do strony {site}', params: { site } }),
  uploaded: ({ site }) => ({ key: 'Wysłano plik na stronę {site}', params: { site } }),
  handedOver: ({ site }) => ({ key: 'Poproszono Cię o krok na stronie {site}', params: { site } }),
  closed: () => ({ key: 'Zamknięto stronę w przeglądarce' }),
  listed: () => ({ key: 'Sprawdzono otwarte strony' }),
};

/** A step that is over, in one line. */
export function browserLabel(step: BrowserStep): StepLabel {
  const [site, element, typed] = [step.site, step.element, step.text].map((value) => shortText(value ?? '', LABEL_CHARS));
  if (!site && step.kind !== 'closed' && step.kind !== 'listed') return { key: 'Użyto przeglądarki' };
  const words = { site, element, text: typed };
  if (step.isUnsure) return (UNSURE[step.kind] ?? (() => ({ key: 'Użyto strony {site}, nie wiadomo, czy zadziałało', params: { site } })))(words);
  const isNameless = step.kind === 'pressed' ? !element : !typed;
  return ((isNameless && NAMELESS[step.kind]) || WORDS[step.kind])(words);
}

/** The sites of a turn, each once. */
export function usedSites(items: readonly ChatItem[]): string[] {
  const used = items.flatMap((item) => {
    const site = item.kind === 'toolCall' ? browserStepOf(item)?.site : undefined;
    return site ? [shortText(site, LABEL_CHARS)] : [];
  });
  return [...new Set(used)];
}

