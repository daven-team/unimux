// The pictures and files of the chats (1.3.0): the address of a picture, the limits both sides share, and who may draw one.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DRAFT_BYTES, DRAWN_PIXELS, DRAWN_SIDE, isDrawnAtOnce, mediaUrl, PICTURE_BYTES } from '../src/shared/chatMedia';
import { chatMediaMessages } from '../src/shared/chatMediaMessages';

const APP = 'src-tauri/crates/unimux-app';
const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

describe('chat media', () => {
  it('has the address that each system gives an own scheme', () => {
    expect(mediaUrl('win32', 't-1', 'm-1')).toBe('http://unimux-media.localhost/t-1/m-1');
    expect(mediaUrl('darwin', 't-1', 'm-1')).toBe('unimux-media://localhost/t-1/m-1');
    expect(mediaUrl('win32', '../x', 'a?b#c')).toBe('http://unimux-media.localhost/..%2Fx/a%3Fb%23c');
  });

  it('draws only pictures of a sane size without a click', () => {
    const drawn = (kind: 'image' | 'file', width?: number, height?: number) => isDrawnAtOnce({ kind, width, height });
    expect([drawn('image', 4000, 4000), drawn('image', 4001, 4000), drawn('image', 8193, 1), drawn('file', 10, 10)]).toEqual([true, false, false, false]);
  });

  it('has the limits of the Rust side', () => {
    const rust = read('src-tauri/crates/unimux-chat/src/media/mod.rs');
    const limit = (name: string) => {
      const written = new RegExp(`pub const ${name}: \\w+ = ([\\d_* MIB]+);`).exec(rust)![1];
      return written.replaceAll('_', '').replace('MIB', '1024 * 1024').split('*').reduce((all, n) => all * Number(n), 1);
    };
    expect({ PICTURE_BYTES, DRAFT_BYTES, DRAWN_PIXELS, DRAWN_SIDE }).toEqual({
      PICTURE_BYTES: limit('PICTURE_BYTES'), DRAFT_BYTES: limit('DRAFT_BYTES'), DRAWN_PIXELS: limit('DRAWN_PIXELS'), DRAWN_SIDE: limit('DRAWN_SIDE'),
    });
  });

  it('knows the message of every refusal of the commands', () => {
    const texts = [...read(`${APP}/src/commands/chat_media.rs`).matchAll(/^const [A-Z_]+: &str = "(.*)";$/gm)].map((m) => m[1]);
    expect(texts.length).toBeGreaterThan(5);
    for (const text of texts) expect(chatMediaMessages).toHaveProperty([text]);
  });
});

describe('the media scheme in the app', () => {
  it('is allowed for pictures only', () => {
    const csp = JSON.parse(read(`${APP}/tauri.conf.json`)).app.security.csp as string;
    const rules = csp.split(';').map((rule) => rule.trim()).filter((rule) => rule.includes('unimux-media'));
    expect(rules).toEqual(["img-src 'self' data: blob: http://unimux-media.localhost unimux-media:"]);
  });

  it('has no capability and is no page to go to', () => {
    for (const folder of ['capabilities', 'capabilities-check']) {
      for (const file of readdirSync(join(APP, folder))) expect(read(`${APP}/${folder}/${file}`), file).not.toContain('unimux-media');
    }
    expect(read(`${APP}/src/windows.rs`)).not.toMatch(/unimux-media|MEDIA_SCHEME/);
  });
});
