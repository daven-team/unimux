import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readRun, releaseProblems } from './ci-run.mjs';
import { readVersions, versionMismatches } from './release-lib.mjs';

const { RELEASE_TAG: tag, BUILD_RUN_ID: runId, RELEASE_REPOSITORY: repository } = process.env;
assert.match(tag ?? '', /^v\d+\.\d+\.\d+$/);
assert.match(runId ?? '', /^\d+$/);
assert.ok(repository);
const exec = (command, args) => execFileSync(command, args, { encoding: 'utf8', windowsHide: true }).trim();
const api = (path) => JSON.parse(exec('gh', ['api', path]));
const commit = exec('git', ['rev-parse', `${tag}^{commit}`]);
const source = JSON.parse(exec('git', ['show', `${tag}:package.json`]));
assert.equal(source.version, tag.slice(1));
// The Tauri version files of the tagged commit too (the binary and the installers carry tauri.conf.json's version).
const mismatches = versionMismatches(readVersions((file) => exec('git', ['show', `${tag}:${file}`])), source.version);
assert.deepEqual(mismatches, [], `version files of ${tag} disagree:\n  ${mismatches.join('\n  ')}`);
assert.ok(existsSync(`docs/releases/${source.version}.md`), 'Release notes are missing');
// The run may be the one of the tag or an earlier one of the same commit (a rehearsal): what counts is that it checked, built
// and signed exactly this commit. The rules are the ones ci-plan.mjs reuses a run by.
const found = await readRun(async (path) => api(path), repository, api(`repos/${repository}/actions/runs/${runId}`));
const problems = releaseProblems(found, { repository, commit });
assert.deepEqual(problems, [], `Run ${runId} may not be published for ${tag}:\n  ${problems.join('\n  ')}`);
console.log(`Verified ${tag}: run ${runId} (${found.run.event}) passed every check and built all three platforms at ${commit}.`);
