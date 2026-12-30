// The notes of the version that is built, for "Co nowego" (src/renderer/src/components/news/ownNotes.ts): they show without a network
// and in the language of the app. `virtual:mc-news/<language>` is { version, notes } from docs/releases/<version>.<language>.md
// (English: <version>.md); `notes` is empty where nobody has written that file. The notes of all other versions come from GitHub.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

const VIRTUAL = 'virtual:mc-news/';
const RESOLVED = `\0${VIRTUAL}`;

export function newsNotes(): Plugin {
  return {
    name: 'mc-news-notes',
    resolveId: (id) => (id.startsWith(VIRTUAL) ? `\0${id}` : null),
    load(id) {
      if (!id.startsWith(RESOLVED)) return null;
      const language = id.slice(RESOLVED.length);
      const { version } = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string };
      const file = resolve(__dirname, 'docs/releases', `${version}${language === 'en' ? '' : `.${language}`}.md`);
      this.addWatchFile(file);
      const notes = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '';
      return `export default ${JSON.stringify({ version, notes })};\n`;
    },
  };
}
