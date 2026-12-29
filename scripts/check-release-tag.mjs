// CI check for tag builds: the tag, every version file of the app (package.json and its lock file, the Cargo workspace and
// its lock file, tauri.conf.json) and the release notes must agree.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { NOTES_LANGUAGES, notesProblems, readVersions, translationProblems, versionMismatches } from './release-lib.mjs';

const tag = process.env.GITHUB_REF_NAME ?? process.argv[2];
assert.match(tag ?? '', /^v\d+\.\d+\.\d+$/, 'Release tags look like v1.2.3');
const version = tag.slice(1);
const mismatches = versionMismatches(readVersions(), version);
assert.deepEqual(mismatches, [], `The tag is ${tag}, but:\n  ${mismatches.join('\n  ')}`);

const notesFile = `docs/releases/${version}.md`;
assert.ok(existsSync(notesFile), `Release notes are missing: ${notesFile}`);
const notes = readFileSync(notesFile, 'utf8').replace(/\r\n/g, '\n');
// Existing release notes retain the name and filenames used when they were published; only new ones follow today's layout.
if (notes.startsWith(`# ajzakomator ${version}\n`)) assert.ok(/^- \S/m.test(notes), `${notesFile} needs at least one bullet point`);
else {
  const problems = notesProblems(notes, version);
  assert.deepEqual(problems, [], `${notesFile}:\n  ${problems.join('\n  ')}`);
  // A missing translation is no reason to hold a release back, one that says something else is.
  for (const file of NOTES_LANGUAGES.map((language) => `docs/releases/${version}.${language}.md`).filter((name) => existsSync(name))) {
    const wrong = translationProblems(notes, readFileSync(file, 'utf8'), version);
    assert.deepEqual(wrong, [], `${file}:\n  ${wrong.join('\n  ')}`);
  }
}
console.log(`Release metadata for ${tag} is consistent (package.json, Cargo.toml, Cargo.lock, tauri.conf.json, notes).`);
