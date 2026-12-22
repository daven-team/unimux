// The HTML pages of the Dashboard (1.3.0, plan 11) load from their own scheme: the app's policy lets it into a frame and
// nothing else, and no window gives it a command.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = 'src-tauri/crates/unimux-app';

describe('the page scheme in the app', () => {
  it('adds only frame-src for the page scheme and keeps script-src', () => {
    const csp = JSON.parse(readFileSync(join(APP, 'tauri.conf.json'), 'utf8')).app.security.csp as string;
    expect(csp.split('; ')).toContain('frame-src http://unimux-page.localhost unimux-page:');
    expect(csp.match(/unimux-page\.localhost/g)).toHaveLength(1);
    expect(csp).toContain("script-src 'self';");
    expect(csp.match(/script-src/g)).toHaveLength(1);
  });

  it('grants the page scheme no capability', () => {
    for (const folder of ['capabilities', 'capabilities-check']) {
      for (const file of readdirSync(join(APP, folder))) {
        const text = readFileSync(join(APP, folder, file), 'utf8');
        expect(text, file).not.toContain('unimux-page');
        expect(JSON.parse(text).remote, file).toBeUndefined();
      }
    }
  });
});
