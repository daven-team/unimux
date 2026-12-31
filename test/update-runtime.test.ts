import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ajza-runtime-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('update window runtime', () => {
  it('carries its logo inside the page (the startup window loads it from resources/update-splash, with no icon next to it)', () => {
    const html = readFileSync(new URL('../resources/update-splash/index.html', import.meta.url), 'utf8');
    expect(html).not.toMatch(/<img|url\((?!#)|https?:\/\/(?!ipc\.localhost)/);
    // Whole at first, and once more in the three parts the faces bring: together they are the same letter and prompt.
    const drawn = (part: string) => [...part.matchAll(/href="#(part-(?:left|right|arrow|cursor))"/g)].map((m) => m[1]).sort();
    const whole = drawn(/<svg class="old"[\s\S]*?<\/svg>/.exec(html)![0]);
    expect(whole).toHaveLength(4);
    expect(drawn([...html.matchAll(/<svg class="part"[\s\S]*?<\/svg>/g)].map((m) => m[0]).join(''))).toEqual(whole);
  });
});

