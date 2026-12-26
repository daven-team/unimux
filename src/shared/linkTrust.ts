// Which links open without a question. 1.2.5: "Nie pytaj więcej o ten adres" trusts one host (with its port): later links to it open
// without the question. The list lives in `settings.trustedLinkHosts` (optional, so older versions keep it untouched) and is
// read defensively here: the file may hold anything.

const MAX_HOSTS = 200;

/** The host (with port) of an http(s) address, lowercased, or null. */
export function linkHost(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The trusted hosts of a stored value: strings only, trimmed, lowercased, without duplicates. */
export function trustedHosts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const host = item.trim().toLowerCase();
    if (host && host.length <= 260 && !out.includes(host)) out.push(host);
    if (out.length >= MAX_HOSTS) break;
  }
  return out;
}

export const isTrustedLink = (raw: unknown, address: string): boolean => {
  const host = linkHost(address);
  return !!host && trustedHosts(raw).includes(host);
};

/**
 * Endings of domains that are endings of files as well: `main.rs` or `build.sh` in an answer reads as a file of the project, and
 * nobody expects a page behind it.
 */
const FILE_ENDINGS = new Set('bar bin box cab cat cc data dot gs ink java la map md mk ml mm mov mp ms nc pages pl pm pro ps pub py rest rs sc sh so st tf tm vi zip'.split(' '));

/** An address in the form two of them are compared in: without https://, www. and the last slash; null when it is no plain one. */
function bareAddress(shown: string): string | null {
  const [, scheme = '', www = '', host = '', rest = ''] = /^(https?:\/\/)?(www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d+)?)((?:[/?#].*)?)$/i.exec(shown) ?? [];
  if (!host || /(?:^|\.)xn--/i.test(host)) return null;
  if (!scheme && !www && FILE_ENDINGS.has(host.slice(host.lastIndexOf('.') + 1).toLowerCase())) return null;
  return `${scheme.toLowerCase() === 'http://' ? 'http://' : ''}${host.toLowerCase()}${/[?#]/.test(rest) ? rest : rest.replace(/\/$/, '')}`;
}

/**
 * Whether the words of a link are its address: all of it and nothing else, so nothing about the click is hidden. The words come from
 * an agent or a page: an address among other words, one that is only a part of the target, a user name, letters from outside a-z and
 * marks nobody sees are all asked about.
 */
export function showsItsAddress(text: string, address: string): boolean {
  const shown = text.trim();
  if (!/^[!-~]+$/.test(shown) || !linkHost(address)) return false;
  const bare = bareAddress(shown);
  return bare !== null && bare === bareAddress(address);
}

/** The sign-in pages of the providers whose commands print one; every other host is asked about. */
const SIGN_IN_HOSTS: Readonly<Record<string, readonly string[]>> = {
  claude: ['claude.com', 'claude.ai'],
  codex: ['auth.openai.com'],
  cursor: ['cursor.com'],
  gemini: ['accounts.google.com'],
  grok: ['accounts.x.ai'],
  copilot: ['github.com'],
};

/** An https address on a known sign-in host of `provider`: the button that names the page is question enough. */
export const isSignInPage = (provider: string, address: string): boolean => {
  const host = linkHost(address);
  return !!host && new URL(address).protocol === 'https:' && !!SIGN_IN_HOSTS[provider]?.includes(host);
};

export const withTrustedHost = (raw: unknown, host: string): string[] => trustedHosts([...trustedHosts(raw), host]);
export const withoutTrustedHost = (raw: unknown, host: string): string[] => trustedHosts(raw).filter((h) => h !== host.toLowerCase());

/** An address in three parts for the dialog: what comes before the host, the host (shown bold) and the rest. */
export function splitAddress(address: string): { before: string; host: string; after: string } {
  try {
    const url = new URL(address);
    const at = address.indexOf(url.host, url.protocol.length);
    if (url.host && at >= 0) return { before: address.slice(0, at), host: url.host, after: address.slice(at + url.host.length) };
  } catch { /* shown as it is */ }
  return { before: '', host: '', after: address };
}
