/**
 * What the user wrote in the address field of the browser beside a chat: an address, or words to search for. The words go to the
 * search engine of the user only once they press Enter; nothing is sent while they write. What an agent opens never comes through
 * here: it gives an address, or gets an error (unimux-browser src/action.rs).
 */

/** `settings.browserSearch`: absent is DuckDuckGo, `off` takes addresses only. */
export type BrowserSearch = 'google' | 'bing' | 'off';
export type SearchEngine = 'duckduckgo' | BrowserSearch;

const PAGES: Readonly<Record<Exclude<SearchEngine, 'off'>, string>> = {
  duckduckgo: 'https://duckduckgo.com/?q=',
  google: 'https://www.google.com/search?q=',
  bing: 'https://www.bing.com/search?q=',
};
/** The engines by the names they have in every language. */
export const SEARCH_ENGINES: readonly { id: Exclude<SearchEngine, 'off'>; name: string }[] = [
  { id: 'duckduckgo', name: 'DuckDuckGo' }, { id: 'google', name: 'Google' }, { id: 'bing', name: 'Bing' },
];

export const normalizeBrowserSearch = (value: unknown): BrowserSearch | undefined => (value === 'google' || value === 'bing' || value === 'off' ? value : undefined);

/** `scheme`: only pages of the web open here. `words`: these are no address, and nothing is searched for. */
export type AddressProblem = 'empty' | 'scheme' | 'words';
export type Address = { url: string; isSearch: boolean } | { problem: AddressProblem };

/** Endings of files that are the end of no name on the web: `node.js` and `package.json` are looked up, not opened. */
const FILE_ENDINGS = new Set(('js ts jsx tsx mjs cjs json html htm css scss txt xml yml yaml toml ini log csv exe dll msi bat cmd ps1 php cpp hpp java kt '
  + 'png jpg jpeg gif webp svg pdf doc docx xls xlsx ppt pptx lock vue sql').split(' '));

/** Whether a word without a scheme is the name of a computer or an address of one, so that it opens. */
function isHost(host: string): boolean {
  if (/^localhost$/i.test(host) || /^\[[\da-f:.]+\]$/i.test(host)) return true;
  if (/^\d+(\.\d+)*$/.test(host)) return /^(\d{1,3}\.){3}\d{1,3}$/.test(host);
  const parts = host.split('.');
  if (parts.length < 2 || parts.some((part) => !/^[\p{L}\p{N}](?:[\p{L}\p{N}_-]*[\p{L}\p{N}])?$/u.test(part))) return false;
  const last = parts[parts.length - 1].toLowerCase();
  return /^(?:\p{L}{2,}|xn--[a-z\d-]+)$/u.test(last) && !FILE_ENDINGS.has(last);
}

/** This computer has no certificate for its own pages. */
const isOwn = (host: string): boolean => /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/i.test(host);

const parsed = (address: string): string | null => {
  try { return new URL(address).href; } catch { return null; }
};

export function readAddress(written: string, engine: SearchEngine): Address {
  const text = written.trim();
  if (!text) return { problem: 'empty' };
  const search = (words: string): Address => (engine === 'off' ? { problem: 'words' } : { url: PAGES[engine] + encodeURIComponent(words), isSearch: true });
  // As in every browser: what begins with "?" is searched for, whatever it looks like.
  if (text.startsWith('?')) return text.length > 1 ? search(text.slice(1).trim()) : { problem: 'empty' };
  if (/^https?:\/\//i.test(text)) {
    const url = /\s/.test(text) ? null : parsed(text);
    return url ? { url, isSearch: false } : search(text);
  }
  if (/\s/.test(text)) return search(text);
  const [, host, rest] = /^(\[[^\]]*\]|[^/?#:@]+)((?::\d{1,5})?(?:[/?#].*)?)$/.exec(text) ?? [];
  if (host && isHost(host)) {
    const url = parsed(`${isOwn(host) ? 'http' : 'https'}://${host}${rest}`);
    if (url) return { url, isSearch: false };
  }
  // `file:`, `javascript:`, `mailto:`: never opened, and what stands behind them is no question to an engine.
  if (/^[a-z][a-z\d+.-]*:(?!\d+$)/i.test(text)) return { problem: 'scheme' };
  return search(text);
}

/** An address as it stands in the field while nobody writes there: without what is the same everywhere. A name in other letters stays as `xn--`, so no page can pass for another. */
export const shownAddress = (url: string): string => url.replace(/^https:\/\//, '').replace(/^([^/?#]+)\/$/, '$1').replace(/^about:blank$/, '');

/** The name of the site of an address, for a tab without a title. */
export function siteOf(url: string): string {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return ''; }
}

/** The address for the browser of the user: only a page of the web leaves unimux. */
export const outsideAddress = (url: string | undefined): string | null => (url && /^https?:\/\//i.test(url) ? url : null);
