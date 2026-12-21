// test/spike-fixtures.test.ts
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without type declarations
import { fixtureFiles, fixtureHeader, redact, validateFixture } from '../scripts/spike-lib.mjs';

const header = JSON.stringify(fixtureHeader({ provider: 'claude', version: '1.0.0', scenario: 'stream-text', argv: ['-p'] }));

describe('spike kit', () => {
  it('redacts work dirs, home, emails, ids and tokens', () => {
    const work = 'C:\\Temp\\unimux-spike-1', home = 'C:\\Users\\someone';
    expect(redact({ cwd: `${work}\\proj`, p: 'C:/Users/someone/.claude', e: 'x a.b@example.com y', h: 'Bearer abc123', k: 'key sk-ant-abcdefgh12',
      accountUuid: '1b4e28ba-2fa1-11d2-883f-0016d3cca427', session_id: 'keep-me' }, { work, home }))
      .toEqual({ cwd: '<WORK>\\proj', p: '<HOME>/.claude', e: 'x <EMAIL> y', h: 'Bearer <TOKEN>', k: 'key <KEY>', accountUuid: '<ID>', session_id: 'keep-me' });
  });
  it('flags personal data and missing headers', () => {
    expect(validateFixture('{"dir":"recv","ms":0,"msg":{}}')).toContain('line 1: not a fixture header');
    expect(validateFixture(`${header}\n{"dir":"recv","ms":1,"msg":{"cwd":"C:\\\\Users\\\\someone\\\\x"}}`)).toContain('line 2: personal path');
    expect(validateFixture(`${header}\n{"dir":"recv","ms":1,"msg":{"m":"a@b.co"}}`)).toContain('line 2: email');
    expect(validateFixture(`${header}\n{"dir":"recv","ms":1,"msg":{"h":"Bearer abc"}}`)).toContain('line 2: token');
    expect(validateFixture(`${header}\n{"dir":"recv","ms":1,"msg":{"cwd":"<HOME>/x"}}`)).toEqual([]);
  });
  it('every committed spike fixture is clean', () => {
    for (const f of fixtureFiles('test/fixtures')) expect(validateFixture(readFileSync(f, 'utf8')), f).toEqual([]);
  });
});

describe('ACP fixtures (S3)', () => {
  it('have spec scenarios and at least one real handshake', () => {
    for (const s of ['stream-text', 'tool-calls', 'file-edit', 'approval', 'plan', 'interrupt', 'resume', 'error'])
      expect(existsSync(`test/fixtures/acp/spec/${s}.jsonl`), s).toBe(true);
    const real = readdirSync('test/fixtures/acp').filter((d) => d !== 'spec');
    expect(real.length).toBeGreaterThanOrEqual(1);
    for (const p of real) {
      const lines = readFileSync(`test/fixtures/acp/${p}/initialize.jsonl`, 'utf8').trim().split('\n').slice(1).map((l) => JSON.parse(l));
      const result = lines.find((l) => l.dir === 'recv' && l.msg?.result)?.msg.result;
      expect(result, p).toHaveProperty('protocolVersion');
    }
  });
});
