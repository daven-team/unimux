/** Which modules of the renderer a page loads: follows the imports in the sources, without a build. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

/** Of a statement `import ... from`, `export ... from`, `import '...'` or `import('...')`: the part between, and where from. */
const IMPORT = /(?:^|\n)\s*(?:import|export)\s+(?!\()((?:type\s+)?[\w$*{][^;'"]*?)\s+from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Types are gone in the build: `import type`, and a list of nothing but types. */
function isTypeOnly(clause: string): boolean {
  if (/^type\s+[\w${*]/.test(clause) && !/^type\s*,/.test(clause)) return true;
  const list = /^\{([\s\S]*)\}$/.exec(clause.trim());
  return list !== null && list[1].split(',').map((name) => name.trim()).filter(Boolean).every((name) => name.startsWith('type '));
}

/** `atStart`: without what an `import('...')` loads later. */
export function importsOf(file: string, atStart = false): string[] {
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/g, '$1');
  return [...text.matchAll(IMPORT)].flatMap(([, clause, from, bare, lazy]) => (clause && isTypeOnly(clause) ? [] : (atStart && lazy ? [] : [from ?? bare ?? lazy])));
}

function find(from: string, name: string): string | null {
  if (!name.startsWith('.')) return null;
  const base = resolve(dirname(from), name.replace(/\?.*$/, ''));
  return ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map((end) => base + end).find((path) => /\.\w+$/.test(path) && existsSync(path)) ?? null;
}

export interface Reach {
  /** Paths from the root of the repository, with who loads each first. */
  modules: Map<string, string | null>;
  packages: Set<string>;
}

/** Everything `entry` loads, at its start or later; only the first with `atStart`. */
export function reachableFrom(entry: string, { atStart = false } = {}): Reach {
  const root = resolve(__dirname, '../..');
  const name = (path: string): string => relative(root, path).replaceAll('\\', '/');
  const modules = new Map<string, string | null>([[name(resolve(root, entry)), null]]);
  const packages = new Set<string>();
  const queue = [resolve(root, entry)];
  for (let file = queue.shift(); file; file = queue.shift()) {
    if (!/\.tsx?$/.test(file)) continue;
    for (const wanted of importsOf(file, atStart)) {
      const found = find(file, wanted);
      if (!found) {
        if (!wanted.startsWith('.')) packages.add(wanted);
        continue;
      }
      if (modules.has(name(found))) continue;
      modules.set(name(found), name(file));
      queue.push(found);
    }
  }
  return { modules, packages };
}

/** How `entry` comes to `path`, for the message of a failing test. */
export function wayTo({ modules }: Reach, path: string): string {
  const way = [path];
  for (let by = modules.get(path); by; by = modules.get(by)) way.unshift(by);
  return way.join(' -> ');
}
