/** Texts of the chat rows that need no component: command output, durations, token counts, reasons of a failed turn. */
import type { FailKind, TokenCounts } from '../../../shared/chatEvents';
import { translate, type MessageKey } from '../../../shared/i18n';
import type { Language } from '../../../shared/languages';

/** Lines of a command's output shown before the user asks for the rest. */
export const OUTPUT_PREVIEW_LINES = 12;

/** Colours, cursor moves and window titles a program writes for a terminal. */
const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b\n]*(?:\x07|\x1b\\)?|[ -/]*[0-~])/g;

/** Command output as plain text: no escape sequences, a line rewritten in place (a progress bar) as it was left. */
export function plainOutput(raw: string): string {
  const text = raw.replace(ESCAPES, '');
  const lines = !text.includes('\r') ? text : text.split('\n').map((line) => {
    const end = line.endsWith('\r') ? line.slice(0, -1) : line;
    return end.slice(end.lastIndexOf('\r') + 1);
  }).join('\n');
  return lines.replace(/\n+$/, '');
}

/** The last `n` lines of a text; `cut`: how many lines before them are left out. */
export function tailLines(text: string, n: number): { text: string; cut: number } {
  const lines = text.split('\n');
  const cut = Math.max(0, lines.length - n);
  return { text: cut > 0 ? lines.slice(cut).join('\n') : text, cut };
}

/** The last part of a path, with either slash. */
export const fileName = (path: string): string => path.split(/[\\/]/).pop() || path;

/** "850 ms", "12 s", "3 min 4 s", past an hour "1 h 3 min": unit symbols every language of the app reads. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const [whole, rest] = minutes < 60 ? [`${minutes} min`, `${seconds % 60} s`] : [`${Math.floor(minutes / 60)} h`, `${minutes % 60} min`];
  return rest.startsWith('0 ') ? whole : `${whole} ${rest}`;
}

/** How long a turn took; `null` for a moment, which is not worth a word, and so for one a hard end of unimux cut off, whose time nobody knows. */
export function turnTime({ durationMs }: { durationMs: number }): string | null {
  return durationMs < 1000 ? null : formatDuration(durationMs);
}

const capital = (word: string): string => word.slice(0, 1).toUpperCase() + word.slice(1);

/** The name of a model as people say it: "Sonnet 5.5", "GPT-5.5 Codex"; the id of one that is written another way. */
export function modelText(id: string): string {
  const name = id.slice(id.lastIndexOf('/') + 1).replace(/\[.*\]$/, '').replace(/-(?:\d{8}|latest)$/, '');
  const claude = /^claude-(?:([a-z]+)-(\d+(?:[-.]\d+)?)|(\d+(?:[-.]\d+)?)-([a-z]+))$/.exec(name);
  if (claude) return `${capital(claude[1] ?? claude[4])} ${(claude[2] ?? claude[3]).replace('-', '.')}`;
  const gpt = /^gpt-([\d.]+[a-z]?)((?:-[a-z]+)*)$/.exec(name);
  if (gpt) return ['GPT-' + gpt[1], ...gpt[2].split('-').filter(Boolean).map(capital)].join(' ');
  return name;
}

/** "Dziś 14:05", "Wczoraj 14:05", then with the date. `today`: the start of the day. */
export function stampText(at: number, today: number, language: Language): string {
  const time = new Date(at).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
  if (at >= today) return translate(language, 'Dziś {time}', { time });
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (at >= yesterday.getTime()) return translate(language, 'Wczoraj {time}', { time });
  const isThisYear = new Date(at).getFullYear() === new Date(today).getFullYear();
  return new Date(at).toLocaleString(language, { day: 'numeric', month: 'long', ...(!isThisYear && { year: 'numeric' }), hour: '2-digit', minute: '2-digit' });
}

/** The sum of the reported counts; `null` when none was. */
function sum(...counts: (number | null)[]): number | null {
  const known = counts.filter((n) => n !== null);
  return known.length > 0 ? known.reduce((a, b) => a + b, 0) : null;
}

/**
 * "1.2k in · 340 out · 8.1k cached", without what was not reported. Counted as on the Usage page: cache writes are new
 * input, reasoning is output.
 */
export function formatTokens(t: TokenCounts, language: Language = 'en'): string {
  const compact = new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 });
  const parts: [MessageKey, number | null][] = [
    ['{tokens} wejścia', sum(t.inputUncached, t.cacheWrite5m, t.cacheWrite1h)],
    ['{tokens} wyjścia', sum(t.output, t.reasoning)],
    ['{tokens} z cache', t.inputCached],
  ];
  return parts
    .flatMap(([key, n]) => (n === null ? [] : [translate(language, key, { tokens: compact.format(n).replace(/K$/, 'k') })]))
    .join(' · ');
}

/** All of them in one number ("43k"); '' when none was reported. */
export function formatTokenTotal(t: TokenCounts, language: Language = 'en'): string {
  const all = sum(t.inputUncached, t.cacheWrite5m, t.cacheWrite1h, t.inputCached, t.output, t.reasoning);
  return all === null ? '' : new Intl.NumberFormat(language, { notation: 'compact', maximumFractionDigits: 1 }).format(all);
}

const FAIL_TEXTS: Record<FailKind, MessageKey> = {
  'process-exited': 'Proces dostawcy zakończył się w trakcie tury',
  limit: 'Osiągnięto limit użycia',
  auth: 'Wymagane logowanie u dostawcy',
  version: 'Ta wersja dostawcy nie działa w trybie Agent',
  protocol: 'Błąd protokołu dostawcy',
  provider: 'Błąd dostawcy',
};

/** Why a turn failed; a kind of a newer version reads as a plain provider error. */
export function failText(kind: FailKind): MessageKey {
  return FAIL_TEXTS[kind] ?? FAIL_TEXTS.provider;
}
