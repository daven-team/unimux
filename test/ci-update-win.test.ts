// test/ci-update-win.test.ts
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types
import { updateArgs } from '../scripts/ci-update-win.mjs';

const root = join(__dirname, '..');

describe('update from 1.2.8', () => {
  it('runs the installer exactly as the update window does', () => {
    expect(readFileSync(join(root, 'src-tauri/crates/unimux-update/src/window.rs'), 'utf8')).toContain('format!("/S /UPDATE --updated /D={}"');
    expect(updateArgs('C:\\uxi')).toEqual(['/S', '/UPDATE', '--updated', '/D=C:\\uxi']);
  });
  it('refuses to run outside a GitHub-hosted Windows runner', () => {
    const r = spawnSync(process.execPath, [join(root, 'scripts/ci-update-win.mjs'), 'a.exe', 'b.exe'], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
    expect(r.status).toBe(2);
  });
  it('is a pinned CI job after the build wherever signed packages are made', () => {
    const ci = load(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')) as { jobs: Record<string, { needs: string[]; if: string; 'runs-on': string; steps: { uses?: string; run?: string }[] }> };
    const job = ci.jobs['update-from-1-2-8'];
    expect(job.needs).toEqual(['plan', 'build']);
    expect(job['runs-on']).toBe('windows-latest');
    expect(job.if).toBe("needs.plan.outputs.packages == 'true' && github.event_name != 'pull_request'");
    expect(job.steps.some((s) => s.run?.includes('node scripts/ci-update-win.mjs'))).toBe(true);
    expect(job.steps.filter((s) => s.uses).every((s) => /@[0-9a-f]{40}\b/.test(s.uses!))).toBe(true);
  });
});
