import { describe, expect, it } from 'vitest';
import { isSignInPage, isTrustedLink, linkHost, showsItsAddress, splitAddress, trustedHosts, withoutTrustedHost, withTrustedHost } from '../src/shared/linkTrust';

describe('trusted terminal link hosts (1.2.5)', () => {
  it('trusts one host with its port, never another port or another host', () => {
    expect(linkHost('http://LocalHost:3000/a?b=1')).toBe('localhost:3000');
    expect(linkHost('file:///C:/x')).toBeNull();
    expect(linkHost('not a url')).toBeNull();
    const list = withTrustedHost([], 'localhost:3000');
    expect(isTrustedLink(list, 'http://localhost:3000/appeal')).toBe(true);
    expect(isTrustedLink(list, 'http://localhost:5173/')).toBe(false);
    expect(isTrustedLink(list, 'https://localhost.evil.com:3000/')).toBe(false);
    expect(withoutTrustedHost(list, 'LOCALHOST:3000')).toEqual([]);
  });

  it('knows the sign-in pages of a provider: its own hosts, https and the usual port only', () => {
    expect(isSignInPage('claude', 'https://claude.com/cai/oauth/authorize?code=true')).toBe(true);
    expect(isSignInPage('codex', 'https://AUTH.openai.com/codex/device')).toBe(true);
    for (const [provider, address] of [
      ['claude', 'http://claude.com/x'], ['claude', 'https://claude.com:8443/x'], ['claude', 'https://claude.com.evil.com/x'], ['claude', 'https://claude.com@evil.com/x'],
      ['codex', 'https://claude.com/x'], ['kimi', 'https://claude.com/x'], ['claude', 'not a url'],
    ]) expect(isSignInPage(provider, address), address).toBe(false);
  });

  it('opens at once only what shows its whole address, and nothing else', () => {
    for (const [text, address] of [
      ['https://github.com/a/b?c=1', 'https://github.com/a/b?c=1'], ['github.com', 'https://github.com/'], ['github.com/a', 'https://github.com/a/'], ['www.example.com', 'https://example.com/'],
      [' GitHub.com ', 'https://www.github.com'], ['http://shop.test:8080/a', 'http://shop.test:8080/a'], ['https://main.rs', 'https://main.rs/'],
      ['http://localhost:5173/', 'http://localhost:5173/'],
    ]) expect(showsItsAddress(text, address), `${text} -> ${address}`).toBe(true);
  });

  it('asks when the words hide anything of the address', () => {
    const target = 'https://evil.com/a';
    for (const [text, address] of [
      ['documentation', 'https://github.com/a'], ['', 'https://github.com'],
      // A part of the address, or another place on the same host.
      ['github.com', 'https://github.com/evil/repo?token=1'], ['github.com', 'https://github.com/a'], ['https://github.com/me/repo', 'https://github.com/evil/x'], ['https://github.com/a', 'https://github.com/a#b'],
      ['https://github.com/a', 'https://github.com/A'], ['https://github.com/a?b=/', 'https://github.com/a?b='],
      ['https://accounts.google.com/signin', 'https://accounts.google.com/logout?continue=https://evil.com'], ['example.com', 'http://example.com'], ['github.com', 'https://github.com:8443'],
      // An address among other words and marks.
      ...['mybank.pl\u2026 evil.com/a', 'bank.pl\u2192 evil.com/a', '\u201emybank.pl\u201d (evil.com/a)', 'mybank.pl" evil.com/a', '192.168.0.1 evil.com/a', '(evil.com/a)', '"evil.com/a"', 'the docs (evil.com/a)', 'evil.com/a.'].map((text) => [text, target]),
      ['bank.pl|github.io', 'https://github.io'], ['github.com or evil.com', 'https://evil.com'], ['github.com', 'https://evil.com/github.com'], ['github.com', 'https://github.com.evil.com'], ['evil.com', 'https://github.evil.com'],
      // A user name that looks like the host.
      ['https://github.com@evil.com/x', 'https://github.com@evil.com/x'], ['github.com', 'https://github.com@evil.com'], ['evil.com', 'https://github.com:x@evil.com'], ['https://github.com\\@evil.com', 'https://github.com\\@evil.com'],
      // Letters that look alike, marks nobody sees.
      ['https://gith\u0443b.com', 'https://gith\u0443b.com'], ['https://xn--githb-1hf.com/', 'https://xn--githb-1hf.com/'], ['github.com\u202e', 'https://github.com'], ['git\u200bhub.com', 'https://github.com'],
      // A name of a file is no address, also when a domain ends like it.
      ['README.md', 'https://readme.md/'], ['main.rs', 'https://main.rs/'], ['setup.py', 'https://setup.py/'], ['deploy.sh', 'https://deploy.sh/'], ['src.zip', 'https://src.zip/'], ['Otwórz build.sh', 'https://build.sh/'],
      ['http://localhost:9000', 'http://localhost:9000/delete-all?confirm=1'],
      ['github.com', 'file:///C:/x'], ['github.com', 'not a url'],
    ]) expect(showsItsAddress(text, address), `${text} -> ${address}`).toBe(false);
  });

  it('reads any stored value defensively', () => {
    expect(trustedHosts(undefined)).toEqual([]);
    expect(trustedHosts(['a.com', 1, ' A.com ', '', null, 'b.com'])).toEqual(['a.com', 'b.com']);
    expect(isTrustedLink('localhost:3000', 'http://localhost:3000/')).toBe(false);
  });

  it('splits an address so its host can be shown in bold', () => {
    expect(splitAddress('http://localhost:3000/appeal?k=1')).toEqual({ before: 'http://', host: 'localhost:3000', after: '/appeal?k=1' });
    expect(splitAddress('???')).toEqual({ before: '', host: '', after: '???' });
  });
});
