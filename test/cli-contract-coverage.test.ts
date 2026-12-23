import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const text = readFileSync(join(__dirname, '..', 'scripts', 'verify-cli-contract.mjs'), 'utf8');

describe('CLI contract check covers spec 5.3.8', () => {
  it.each(['--input-format', '--output-format', '--verbose', '--include-partial-messages', '--permission-prompt-tool', '--resume', '--session-id',
    '--fork-session', '--mcp-config', '--strict-mcp-config', '--append-system-prompt', '--agents'])('claude %s', (flag) => {
    expect(text).toContain(`'${flag}'`);
  });
  it('checks codex app-server and its schema', () => {
    expect(text).toContain('app-server');
    expect(text).toContain('generate-json-schema');
    expect(text).toContain('codex-app-server-schema');
  });
  it('handshakes installed ACP providers with a 10 s timeout', () => {
    expect(text).toMatch(/['"]initialize['"]/);
    expect(text).toMatch(/10_?000/);
  });
});
