import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a script without types
import { helperPlaces } from '../scripts/sign-mac-helper.mjs';

const root = resolve('repo');
const target = join(root, 'src-tauri', 'target');

describe('the voice program of a macOS bundle', () => {
  it('is looked for where the build that is packed left it', () => {
    expect(helperPlaces(root, { TAURI_ENV_TARGET_TRIPLE: 'x86_64-apple-darwin', TAURI_ENV_DEBUG: 'false' }))
      .toEqual([join(target, 'x86_64-apple-darwin', 'release', 'unimux-voice'), join(target, 'release', 'unimux-voice')]);
    expect(helperPlaces(root, { TAURI_ENV_DEBUG: 'true' })).toEqual([join(target, 'debug', 'unimux-voice')]);
    expect(helperPlaces(root, { CARGO_TARGET_DIR: 'other' })).toEqual([join(root, 'other', 'release', 'unimux-voice')]);
  });

  it('is signed before the bundle is packed', () => {
    const conf = JSON.parse(readFileSync('src-tauri/crates/unimux-app/tauri.macos.conf.json', 'utf8'));
    expect(conf.build.beforeBundleCommand).toEqual({ script: 'node scripts/sign-mac-helper.mjs', cwd: '../../..' });
  });
});
