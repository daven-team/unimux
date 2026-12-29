// Writes what Rust needs of the texts in src/shared and in the gallery:
// - src-tauri/gen/messages.json from the shared message tables (src/shared/messages.ts and the *Messages files it spreads):
//   { "<Polish key>": [en, de, es, fr, pt] }. Rust's unimux_core::i18n::translate reads it, so dialogs shown by the Rust side
//   use exactly the texts of the TS tables.
// - src-tauri/gen/ready-agents.json from the ready agents (src/renderer/src/starterGallery/content/agents.ts) and the names of the
//   faces: { agents: { <id>: { title, job, starters } }, faces: { <face>: name } }, all as Polish keys of messages.json.
// `--check` fails (exit 1) when a committed file differs (CI drift check).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const load = async (file) => (await runnerImport(resolve(root, 'src', file), { configFile: false, logLevel: 'silent', root })).module;

const [{ messages }, { STARTER_AGENTS }, { FACE_LABELS }] = await Promise.all([
  load('shared/messages.ts'), load('renderer/src/starterGallery/content/agents.ts'), load('renderer/src/catalog/faceLabels.ts'),
]);
const rows = Object.entries(messages);
const agents = Object.fromEntries(STARTER_AGENTS.map(({ id, title, job, starters }) => [id, { title, job, starters }]));
const files = [
  { name: 'messages.json', count: `${rows.length} rows`, text: `{\n${rows.map(([key, row]) => `${JSON.stringify(key)}:${JSON.stringify(row)}`).join(',\n')}\n}\n` },
  { name: 'ready-agents.json', count: `${STARTER_AGENTS.length} agents`, text: `${JSON.stringify({ agents, faces: FACE_LABELS }, null, 2)}\n` },
];

const isCheck = process.argv.includes('--check');
for (const { name, count, text } of files) {
  const out = resolve(root, 'src-tauri/gen', name);
  if (!isCheck) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text);
    console.log(`wrote ${out} (${count})`);
    continue;
  }
  let current = '';
  // A checkout with CRLF endings is no difference.
  try { current = readFileSync(out, 'utf8').replaceAll('\r\n', '\n'); } catch { /* missing counts as a difference */ }
  if (current === text) console.log(`${name} up to date (${count})`);
  else {
    console.error(`src-tauri/gen/${name} is out of date: run \`npm run gen:messages\`.`);
    process.exitCode = 1;
  }
}
