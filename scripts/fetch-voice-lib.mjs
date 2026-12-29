// The library of the voice engine (sherpa-onnx, linked into the program `unimux-voice`) and its pause detector: downloaded
// once, checked by size and sha256, unpacked once for all target folders. Unpacked it takes 1.2 GB on Windows, so only builds
// with the feature `voice-engine` need it; scripts/msvc-run.mjs calls this for them.
//
// Where it goes: UNIMUX_SHERPA_DIR, else a folder of this computer outside of the repository (see `rootDir`):
//   dl/                   the archives and the pause detector, which is built into the program (CI keeps this folder in
//                         its cache; they are checked in every run)
//   <rust target>/lib     the unpacked library; `checked.json` beside it says from which archive
//
//   node scripts/fetch-voice-lib.mjs [--target <rust target>] [--github-env]
// --github-env hands SHERPA_ONNX_LIB_DIR, UNIMUX_SILERO and the folder itself on to the next steps of a CI job.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

/** The same version as the crate `sherpa-onnx` in src-tauri/Cargo.toml: test/voice-build.test.ts holds them together. */
export const VERSION = '2.0.4';
const RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
const archive = (stem, bytes, sha256) => ({ stem, file: `${stem}.tar.bz2`, url: `${RELEASE}/v${VERSION}/${stem}.tar.bz2`, bytes, sha256 });

export const ARCHIVES = {
  'x86_64-pc-windows-msvc': archive(`sherpa-onnx-v${VERSION}-win-x64-static-MT-Release-lib`, 130405260, 'e20324f24f74efd6977b7b17bd21f0304e019c49f57f03fc81b40302c29a2be3'),
  'aarch64-apple-darwin': archive(`sherpa-onnx-v${VERSION}-osx-arm64-static-lib`, 23021987, '9ad41dac6b0dec78a6750a494eb596c9eadce91e0f232bfe1b361b1ced7cd25e'),
  'x86_64-apple-darwin': archive(`sherpa-onnx-v${VERSION}-osx-x64-static-lib`, 22672069, '70a47de34c8a1708d80720940b3f197fefef690fd6837e1cbb1772527041a9a2'),
};
export const SILERO = {
  file: 'silero_vad_v5.onnx',
  url: `${RELEASE}/asr-models/silero_vad_v5.onnx`,
  bytes: 2313101,
  sha256: '6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396',
};

/** The Rust target of this computer. */
export function hostTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return 'x86_64-pc-windows-msvc';
  return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
}

/** The Rust target a cargo or Tauri command line builds for. */
export function targetOf(args) {
  const at = args.indexOf('--target');
  return at >= 0 ? args[at + 1] : (args.find((a) => a.startsWith('--target='))?.slice('--target='.length) ?? hostTarget());
}

/** Whether a cargo or Tauri command line builds the engine. */
export function wantsEngine(args) {
  return args.some((a, i) => {
    const list = a.startsWith('--features=') ? a.slice('--features='.length) : ['--features', '-F', '-f'].includes(args[i - 1]) ? a : '';
    return list.split(/[\s,]+/).some((f) => ['voice-engine', 'unimux-app/voice-engine', 'engine', 'unimux-voice/engine'].includes(f));
  });
}

function rootDir() {
  if (process.env.UNIMUX_SHERPA_DIR) return resolve(process.env.UNIMUX_SHERPA_DIR);
  const ours = 'D:\\Projekty\\ajz-target';
  if (process.platform === 'win32' && existsSync(ours)) return join(ours, `sherpa-${VERSION}`);
  const cache = process.platform === 'win32' ? (process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')) : join(homedir(), 'Library', 'Caches');
  return join(cache, 'unimux-build', `sherpa-${VERSION}`);
}

/** Whether the file has the size and the sha256 it must have. */
export async function isWhole(path, { bytes, sha256 }) {
  if (!existsSync(path) || statSync(path).size !== bytes) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex') === sha256;
}

/** `path` with the checked content of `wanted`; a wrong file is thrown away and never used. */
export async function fetchChecked(wanted, path, { tries = 3, say = console.log, pause = 3000 } = {}) {
  if (await isWhole(path, wanted)) return;
  const part = `${path}.${process.pid}.part`;
  let why = '';
  for (let i = 1; i <= tries; i++) {
    say(`fetch-voice-lib: ${wanted.file} (${Math.round(wanted.bytes / 1e6)} MB)${i > 1 ? `, try ${i}: ${why}` : ''}`);
    try {
      const response = await fetch(wanted.url);
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      await pipeline(Readable.fromWeb(response.body), createWriteStream(part));
      if (!(await isWhole(part, wanted))) throw new Error('it is not the file it should be (size or sha256)');
      renameSync(part, path);
      return;
    } catch (error) {
      why = error.message;
      rmSync(part, { force: true });
      if (i < tries) await new Promise((go) => setTimeout(go, pause * i));
    }
  }
  throw new Error(`${wanted.url}: ${why}`);
}

function unpack(from, into) {
  // The tar of Windows reads bzip2 by itself; the one of Git Bash, first on PATH in a CI step, needs a program for it.
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const result = spawnSync(tar, ['-xjf', from, '-C', into], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
  if (result.status !== 0) throw new Error(`${tar} could not unpack ${from}: ${result.error?.message ?? `exit ${result.status}`}`);
}

/** The variables a build with the engine needs. Downloads and unpacks what is missing. */
export async function voiceEnv(target = hostTarget()) {
  const wanted = ARCHIVES[target];
  if (!wanted) throw new Error(`the voice engine has no library for ${target}`);
  const root = rootDir();
  mkdirSync(join(root, 'dl'), { recursive: true });
  const [folder, silero] = [join(root, target), join(root, 'dl', SILERO.file)];
  const checked = join(folder, 'checked.json');
  await fetchChecked(SILERO, silero);
  const isThere = existsSync(checked) && JSON.parse(readFileSync(checked, 'utf8')).sha256 === wanted.sha256;
  if (!isThere) {
    const packed = join(root, 'dl', wanted.file);
    await fetchChecked(wanted, packed);
    // Unpacked beside it and moved in one step: a run that was broken off leaves nothing half done.
    const next = join(root, `next-${process.pid}`);
    rmSync(next, { recursive: true, force: true });
    mkdirSync(next);
    unpack(packed, next);
    writeFileSync(join(next, wanted.stem, 'checked.json'), JSON.stringify({ archive: wanted.file, sha256: wanted.sha256 }));
    rmSync(folder, { recursive: true, force: true });
    renameSync(join(next, wanted.stem), folder);
    rmSync(next, { recursive: true, force: true });
  }
  const lib = join(folder, 'lib');
  if (!existsSync(lib)) throw new Error(`no library in ${folder}: delete the folder and run this again`);
  return { SHERPA_ONNX_LIB_DIR: lib, UNIMUX_SILERO: silero };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    const lines = Object.entries(await voiceEnv(targetOf(args))).map(([name, value]) => `${name}=${value}`);
    if (args.includes('--github-env')) appendFileSync(process.env.GITHUB_ENV, `${[...lines, `UNIMUX_SHERPA_DIR=${rootDir()}`].join('\n')}\n`);
    console.log(lines.join('\n'));
  } catch (error) {
    console.error(`fetch-voice-lib: ${error.message}`);
    process.exit(1);
  }
}
