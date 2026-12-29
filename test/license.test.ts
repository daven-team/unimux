// test/license.test.ts
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(f, 'utf8');
const SPDX = 'PolyForm-Noncommercial-1.0.0';

describe('license', () => {
  it('LICENSE is the PolyForm Noncommercial License 1.0.0', () => {
    const t = read('LICENSE');
    expect(t.startsWith('# PolyForm Noncommercial License 1.0.0')).toBe(true);
    expect(t).toContain('<https://polyformproject.org/licenses/noncommercial/1.0.0>');
    for (const h of ['## Acceptance', '## Copyright License', '## Distribution License', '## Notices', '## Changes and New Works License',
      '## Patent License', '## Noncommercial Purposes', '## Personal Uses', '## Noncommercial Organizations', '## Fair Use',
      '## No Other Rights', '## Patent Defense', '## Violations', '## No Liability', '## Definitions']) expect(t).toContain(h);
    expect(t).not.toMatch(/MIT License|Permission is hereby granted/);
  });
  it('NOTICE carries the required notice and the MIT history', () => {
    const n = read('NOTICE');
    expect(n).toContain('Required Notice: Copyright 2026 adamejzak (ajzak) and AzozowskY (azozowsky)');
    expect(n).toMatch(/up to and including 1\.2\.8[^\n]*MIT License/);
    expect(n).toMatch(/third-party/i);
  });
  it('the font of the app comes with its license, in the repo and in the build', () => {
    expect(read('NOTICE')).toMatch(/Inter[^]*SIL Open Font License 1\.1/);
    expect(read('src/renderer/src/theme/fonts/OFL.txt')).toMatch(/^Copyright 2020 The Inter Project Authors[^]*SIL OPEN FONT LICENSE Version 1\.1/);
    // The page of the update window takes the whole folder along.
    expect(read('vite.config.tauri.ts')).toContain("['fonts.css', 'fonts']");
  });
  it('NOTICE has the whole license of the engine that draws the faces', () => {
    const own = readFileSync('node_modules/@meowsora/bloub-core/LICENSE', 'utf8').replaceAll('\r', '').trim();
    expect(own.match(/^Copyright/gm)).toHaveLength(2);
    expect(read('NOTICE').replaceAll('\r', '')).toContain(own);
  });
  it('both come with the app as files, on every system', () => {
    const app = 'src-tauri/crates/unimux-app';
    const resources = (file: string) => JSON.parse(read(`${app}/${file}`)).bundle.resources ?? {};
    expect(resources('tauri.conf.json')).toEqual({ '../../../LICENSE': 'resources/LICENSE.txt', '../../../NOTICE': 'resources/NOTICE.txt',
      // Of the library inside the voice program.
      '../../../resources/licenses/Apache-2.0.txt': 'resources/LICENSE-Apache-2.0.txt' });
    // A system adds its own to these: Tauri merges two objects, a list in one of them would take the place of ours.
    for (const system of ['windows', 'macos']) expect(Array.isArray(resources(`tauri.${system}.conf.json`)), system).toBe(false);
  });
  it('every manifest names the SPDX id', () => {
    expect(JSON.parse(read('package.json')).license).toBe(SPDX);
    expect(JSON.parse(read('package-lock.json')).packages[''].license).toBe(SPDX);
    expect(read('src-tauri/Cargo.toml')).toMatch(/\[workspace\.package\][^[]*\nlicense = "PolyForm-Noncommercial-1\.0\.0"/);
    expect(JSON.parse(read('src-tauri/crates/unimux-app/tauri.conf.json')).bundle.copyright).toBe('Copyright 2026 ajzak, azozowsky');
  });
  it('both READMEs describe the license and the MIT history', () => {
    for (const f of ['README.md', 'README.pl.md']) {
      const r = read(f);
      expect(r, f).toContain('PolyForm Noncommercial 1.0.0');
      expect(r, f).toContain('(NOTICE)');
      expect(r, f).toMatch(/1\.2\.8/);
      expect(r, f).not.toContain('img.shields.io/github/license');
      expect(r, f).not.toMatch(/^\[MIT\]\(LICENSE\)/m);
    }
  });
  it('the files we wrote have no em or en dash', () => {
    for (const f of ['NOTICE', 'README.md', 'README.pl.md']) expect(read(f), f).not.toMatch(/[\u2013\u2014]/);
  });
});
