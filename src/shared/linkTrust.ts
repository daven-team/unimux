// Which links open without a question. 1.2.5, from a terminal: "Nie pytaj więcej o ten adres" trusts one host (with its port): later links to it open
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

/** An http(s) address without a user name in it: `https://github.com@evil.com` looks like the wrong page. */
function plainUrl(address: string): URL | null {
  try {
    const url = new URL(address);
    return linkHost(address) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** A page of this computer (a server an agent just started): it leads nowhere else. */
export const isLocalLink = (address: string): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(plainUrl(address)?.hostname ?? '');

const withoutWww = (host: string): string => host.replace(/^www\./, '');
/** Marks that are not seen, or that turn the direction of the text around. */
const HIDDEN = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/;

/**
 * Whether the words of a link say where it leads: every address in them is on its host. False for a host with letters from
 * outside a-z (they can look like others), for a user name in the address and for words without an address.
 */
export function showsItsHost(text: string, address: string): boolean {
  const url = plainUrl(address);
  if (!url || HIDDEN.test(text) || /(?:^|\.)xn--/.test(url.hostname)) return false;
  const named = text.toLowerCase().match(/(?:https?:\/\/[^\s<>"'()]+|(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?::\d+)?(?=[/?#\s.,;:!)]|$)(?:[/?#][^\s<>"'()]*)?)/gu) ?? [];
  const own = withoutWww(url.host);
  return named.length > 0 && named.every((shown) => {
    const seen = plainUrl(shown.startsWith('http') ? shown : `${url.protocol}//${shown}`);
    return !!seen && withoutWww(seen.host) === own;
  });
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
