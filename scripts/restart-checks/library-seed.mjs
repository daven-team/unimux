// The Library part of the restart seed test/fixtures/state-1.2.8-rich.json (LB-2.6): 300 notes and 200 snippets the way 1.2.8
// left them, both of its panels open. 20 snippets hold the id of a note and 3 share one id, so the first load has ids to
// repair; every 10th note is pinned; some items belong to the active project and some to another one.
//
//   node scripts/restart-checks/library-seed.mjs --write    rewrites the keys notes, snippets, snippetsOpen, notesOpen of the seed
//   node scripts/restart-checks/library-seed.mjs --check    exits 1 when they differ from the generator
//
// This module is no restart check itself: verify-restart-existing-data.mjs skips the `*-seed.mjs` files of this folder.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'state-1.2.8-rich.json');
const NOTES = 300;
const SNIPPETS = 200;
/** The first snippets hold the ids note-0, note-3, note-6 ... */
const NOTE_ID_SNIPPETS = 20;
/** The last snippets all hold the id snip-dup. */
const REPEATED_SNIPPETS = 3;
const T0 = 1_765_000_000_000;

const inProject = (projectId) => (projectId ? { projectId } : {});

function note(i, activeProjectId) {
  return {
    id: `note-${i}`,
    name: `Notatka ${i}`,
    text: `- [ ] zadanie ${i}\n- [x] gotowe\n#t${i % 7}`,
    ...(i % 10 === 0 ? { pinned: true } : {}),
    ...inProject(i % 4 === 0 ? activeProjectId : i % 9 === 0 ? 'p-other' : null),
    ...(i % 25 === 1 ? { color: '#22c55e' } : {}),
    ...(i % 50 === 2 ? { language: 'sql' } : {}),
    updatedAt: T0 + i * 1000,
  };
}

function snippet(i, activeProjectId) {
  const id = i < NOTE_ID_SNIPPETS ? `note-${i * 3}` : i >= SNIPPETS - REPEATED_SNIPPETS ? 'snip-dup' : `snip-${i}`;
  return {
    id,
    name: `Snippet ${i}`,
    ...(i % 25 === 2 ? { text: `git checkout {{branch}} # ${i}`, values: { branch: 'main' } } : { text: `echo ${i}` }),
    autoSend: i % 2 === 0,
    ...inProject(i % 5 === 0 ? activeProjectId : i % 11 === 0 ? 'p-other' : null),
    ...(i % 25 === 3 ? { color: '#38bdf8', icon: '🧪' } : {}),
  };
}

/** The four keys of the seed: `notes`, `snippets` and the two open 1.2.8 panels. */
export function librarySeed(activeProjectId) {
  return {
    snippets: Array.from({ length: SNIPPETS }, (_, i) => snippet(i, activeProjectId)),
    notes: Array.from({ length: NOTES }, (_, i) => note(i, activeProjectId)),
    snippetsOpen: true,
    notesOpen: true,
  };
}

/** How many items of the seed the Library lists with this project active (before the cap on drawn cards). */
export function expectedVisible(seed, activeProjectId) {
  return [...seed.notes, ...seed.snippets].filter((x) => !x.projectId || x.projectId === activeProjectId).length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  if (!fixture.activeProjectId) {
    console.error('the seed has no activeProjectId: the library part needs one');
    process.exit(1);
  }
  const want = librarySeed(fixture.activeProjectId);
  if (mode === '--write') {
    // Assigning keeps the place of the keys the seed already has.
    writeFileSync(FIXTURE, `${JSON.stringify(Object.assign(fixture, want), null, 2)}\n`);
    console.log(`wrote ${want.notes.length} notes and ${want.snippets.length} snippets`);
  } else if (mode === '--check') {
    const differ = Object.keys(want).filter((key) => JSON.stringify(fixture[key]) !== JSON.stringify(want[key]));
    if (differ.length) {
      console.error(`the seed differs from the generator in ${differ.join(', ')}: run node scripts/restart-checks/library-seed.mjs --write`);
      process.exit(1);
    }
    console.log('the library part of the seed is up to date');
  } else {
    console.error('usage: node scripts/restart-checks/library-seed.mjs --write | --check');
    process.exit(1);
  }
}
