import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { maskSecrets, shortText } from '../src/shared/secretMask';

/** Rust reads the same cases (`redact.rs`). */
const cases = JSON.parse(readFileSync(join(__dirname, 'fixtures/secret-masking.json'), 'utf8')) as [string, string][];

describe('masking of secrets', () => {
  it.each(cases)('%s', (text, masked) => {
    expect(maskSecrets(text)).toBe(masked);
    expect(maskSecrets(masked)).toBe(masked);
  });
  it('masks before it cuts, so no half of a key is left', () => {
    const key = `sk-${'aB3'.repeat(20)}`;
    for (let before = 0; before < 90; before++) expect(shortText(`${'x'.repeat(before)} ${key} end`, 80)).not.toContain('aB3');
    expect(shortText(`curl -u me:${'long'.repeat(40)} x`, 80)).toBe('curl -u *** x');
  });
  it('takes no longer for one endless word than for a text of its length', () => {
    const start = performance.now();
    expect(maskSecrets('a'.repeat(32_000))).toHaveLength(32_000);
    expect(performance.now() - start).toBeLessThan(500);
  });
  it('makes one short line', () => {
    expect(shortText('one\n  two', 80)).toBe('one two');
    expect(shortText('a-'.repeat(200_000), 80)).toHaveLength(80);
    expect(shortText('a'.repeat(90), 80)).toBe(`${'a'.repeat(77)}...`);
  });
});
