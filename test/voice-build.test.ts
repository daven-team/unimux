// The library of the voice (scripts/fetch-voice-lib.mjs) and the builds that carry it.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without type declarations
import { ARCHIVES, fetchChecked, hostTarget, SILERO, targetOf, VERSION, wantsEngine } from '../scripts/fetch-voice-lib.mjs';

const read = (path: string) => readFileSync(path, 'utf8');
const undo: (() => void)[] = [];
afterEach(() => { for (const f of undo.splice(0).reverse()) f(); });

describe('the library of the voice', () => {
  it('is the version that the crate was written for, for every system we build', () => {
    expect(read('src-tauri/Cargo.toml')).toContain(`sherpa-onnx = { version = "=${VERSION}"`);
    expect(read('src-tauri/Cargo.lock')).toContain(`name = "sherpa-onnx-sys"\nversion = "${VERSION}"`);
    expect(Object.keys(ARCHIVES).sort()).toEqual(['aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc']);
    for (const wanted of [...Object.values(ARCHIVES), SILERO] as { url: string; bytes: number; sha256: string }[]) {
      expect(wanted.url).toMatch(/^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\//);
      expect(wanted.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(wanted.bytes).toBeGreaterThan(1e6);
    }
    expect(hostTarget('win32', 'x64')).toBe('x86_64-pc-windows-msvc');
    expect(hostTarget('darwin', 'arm64')).toBe('aarch64-apple-darwin');
    expect(hostTarget('darwin', 'x64')).toBe('x86_64-apple-darwin');
  });

  it('is fetched only for the builds that need it', () => {
    const args = (line: string) => line.split(' ');
    for (const line of ['tauri build --features voice-engine', 'tauri build --features dev-overrides,voice-engine --ci', 'tauri build -f voice-engine',
      'cargo build -p unimux-voice --features engine', 'cargo clippy --features=unimux-app/voice-engine']) expect(wantsEngine(args(line)), line).toBe(true);
    for (const line of ['tauri dev', 'tauri build', 'cargo test --workspace', 'tauri build --features dev-overrides,test-bridge', 'cargo run voice-engine'])
      expect(wantsEngine(args(line)), line).toBe(false);
    expect(targetOf(args('tauri build --target x86_64-apple-darwin --ci'))).toBe('x86_64-apple-darwin');
    expect(targetOf(args('cargo build --target=aarch64-apple-darwin'))).toBe('aarch64-apple-darwin');
    expect(targetOf(args('tauri build'))).toBe(hostTarget());
  });

  it('is never used when it is another file, and tried again when the connection broke', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'unimux-voice-lib-'));
    undo.push(() => rmSync(dir, { recursive: true, force: true }));
    const right = Buffer.from('the library');
    const answers = [Buffer.from('the l1brary'), Buffer.from('the lib'), right];
    let asked = 0;
    const server: Server = createServer((_request, response) => { response.end(answers[Math.min(asked++, 2)]); });
    await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
    undo.push(() => server.close());
    const wanted = { file: 'lib', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/lib`, bytes: right.length, sha256: createHash('sha256').update(right).digest('hex') };
    const path = join(dir, 'lib');
    const quiet = { say: () => {}, pause: 1 };
    await expect(fetchChecked(wanted, path, { ...quiet, tries: 2 })).rejects.toThrow('sha256');
    expect(readdirSync(dir)).toEqual([]);
    await fetchChecked(wanted, path, quiet);
    expect(read(path)).toBe('the library');
    await fetchChecked(wanted, path, quiet);
    expect(asked).toBe(3);
    // Changed on the disk since.
    writeFileSync(path, 'the l1brary');
    await fetchChecked(wanted, path, quiet);
    expect(read(path)).toBe('the library');
  });
});

describe('the voice in the builds', () => {
  const scripts = JSON.parse(read('package.json')).scripts as Record<string, string>;

  it('is in everything we give to people and not where it only costs time', () => {
    for (const name of ['build', 'build:release', 'build:check:voice']) expect(wantsEngine(scripts[name].split(' ')), name).toBe(true);
    for (const name of ['dev', 'build:check']) expect(wantsEngine(scripts[name].split(' ')), name).toBe(false);
    expect(read('scripts/test-build.mjs')).toContain("execSync('npm run build:check:voice'");
    let builds = 0;
    for (const file of readdirSync('.github/workflows')) {
      const text = read(join('.github/workflows', file));
      // A job that builds the voice has fetched its library before.
      for (const job of text.split(/^ {2}(?=[\w-]+:$)/m)) {
        const build = /npx tauri build.*|npm run build:check:voice/.exec(job);
        if (!build) continue;
        builds++;
        if (build[0].startsWith('npx')) expect(wantsEngine(build[0].split(' ')), `${file}: ${build[0]}`).toBe(true);
        const library = job.indexOf('uses: ./.github/actions/voice-lib');
        expect(library > 0 && library < build.index, `${file}: ${build[0]}`).toBe(true);
      }
      expect(text, file).not.toMatch(/npm run build(:release)?$/m);
    }
    // The packages of ci.yml, and the bundles and the check build of tauri.yml.
    expect(builds).toBe(3);
  });

  it('keeps its program and its models apart: an update takes the one, an uninstall both', () => {
    const hooks = read('src-tauri/resources/installer-hooks.nsh');
    const [before, after] = [hooks.indexOf('!macro NSIS_HOOK_PREINSTALL'), hooks.indexOf('!macro NSIS_HOOK_POSTUNINSTALL')];
    expect(hooks.slice(before, hooks.indexOf('!macro NSIS_HOOK_POSTINSTALL'))).toContain('!insertmacro UNIMUX_END_VOICE');
    expect(hooks.slice(after)).toMatch(/\$\{If\} \$UpdateMode <> 1\s+\$\{AndIf\} \$EXEDIR != \$INSTDIR\s+RMDir \/r "\$LOCALAPPDATA\\unimux-voice"/);
    expect(hooks.match(/RMDir \/r "\$LOCALAPPDATA/g)).toHaveLength(1);
  });

  it('names what it is made of', () => {
    const notice = read('NOTICE');
    for (const name of ['sherpa-onnx', 'ONNX Runtime', 'Silero', 'Parakeet', 'Supertonic']) expect(notice).toContain(name);
    expect(existsSync('src-tauri/crates/unimux-app/src/bin/unimux-voice.rs')).toBe(true);
  });
});
