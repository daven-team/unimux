import { describe, expect, it } from 'vitest';
import { isLocalLink, isSignInPage, isTrustedLink, linkHost, showsItsHost, splitAddress, trustedHosts, withoutTrustedHost, withTrustedHost } from '../src/shared/linkTrust';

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

  it('opens at once what says where it leads, and asks about the rest', () => {
    for (const [text, address] of [
      ['https://github.com/a/b?c=1', 'https://github.com/a/b?c=1'], ['github.com', 'https://github.com/a'], ['www.example.com', 'http://example.com/'],
      ['the docs (docs.rs/serde)', 'https://docs.rs/serde'], ['http://shop.test:8080/a', 'http://shop.test:8080/a'], ['example.com.', 'https://example.com'],
    ]) expect(showsItsHost(text, address), `${text} -> ${address}`).toBe(true);
    for (const [text, address] of [
      ['documentation', 'https://github.com/a'], ['', 'https://github.com'],
      // Another host in the text, also beside the right one or as its beginning.
      ['github.com', 'https://evil.com/github.com'], ['github.com', 'https://github.com.evil.com'], ['https://github.com', 'https://evil.com'], ['github.com or evil.com', 'https://evil.com'],
      ['evil.com', 'https://github.evil.com'], ['github.com', 'https://github.com:8443'],
      // A user name that looks like the host.
      ['https://github.com@evil.com/x', 'https://github.com@evil.com/x'], ['github.com', 'https://github.com@evil.com'], ['evil.com', 'https://github.com:x@evil.com'],
      // Letters that look alike, marks nobody sees.
      ['https://gith\u0443b.com', 'https://gith\u0443b.com'], ['github.com', 'https://gith\u0443b.com'], ['github.com\u202e', 'https://github.com'],
      ['a file.ts', 'https://github.com'], ['github.com', 'file:///C:/x'], ['github.com', 'not a url'],
    ]) expect(showsItsHost(text, address), `${text} -> ${address}`).toBe(false);
  });

  it('knows a page of this computer', () => {
    for (const address of ['http://localhost:5173/a', 'http://127.0.0.1:3000', 'https://[::1]:8443/']) expect(isLocalLink(address), address).toBe(true);
    for (const address of ['http://localhost.evil.com', 'http://localhost@evil.com', 'http://user@localhost', 'http://127.0.0.1.evil.com', 'http://192.168.0.2', 'file:///C:/localhost', '']) expect(isLocalLink(address), address).toBe(false);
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
