// The rows of the page Files: headings of time, tiles side by side, the keys that walk them and the tree of folders (1.3.1).
import { describe, expect, it } from 'vitest';
import type { AgentFile } from '../src/shared/agentFiles';

// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the renderer.
const src = '../src/renderer/src/';
const { fileRows, folderRows, groupOf, isPicture, nextFile, placeKey, placeOfKey, placeQuery } = await import(/* @vite-ignore */ `${src}agentFiles/fileRows`);

const now = new Date(2026, 11, 31, 9).getTime();
const at = (day: number, hour = 12, month = 11) => new Date(2026, month, day, hour).getTime();
const file = (id: string, time: number) => ({ id, at: time }) as AgentFile;

it('files are put under the day, the week and then the month they came', () => {
  expect([at(31, 0), at(30, 23), at(30, 0), at(29), at(25, 0), at(24, 23), at(3, 1, 10)].map((time) => groupOf(time, now)))
    .toEqual(['today', 'yesterday', 'yesterday', 'week', 'week', '2026-11', '2026-10']);
});

describe('the rows', () => {
  const files = [file('a', at(31, 8)), file('b', at(31, 7)), file('c', at(31, 6)), file('d', at(30))];
  const shape = (columns: number, time: number | null) => fileRows(files, columns, time).map((row: any) => row.group ?? row.files.map(({ id }: AgentFile) => id).join(''));
  it('begin anew under every heading, and have none when they are sorted by name', () => {
    expect(shape(2, now)).toEqual(['today', 'ab', 'c', 'yesterday', 'd']);
    expect(shape(1, now)).toEqual(['today', 'a', 'b', 'c', 'yesterday', 'd']);
    expect(shape(3, null)).toEqual(['abc', 'd']);
  });
  it('are walked with the arrows, up and down in their column', () => {
    const rows = fileRows(files, 2, now);
    const go = (key: string, from: number) => nextFile(key, from, rows, 2, files.length);
    expect([go('ArrowDown', 1), go('ArrowDown', 2), go('ArrowUp', 3), go('ArrowUp', 0), go('ArrowRight', 3), go('ArrowLeft', 1), go('End', 0), go('Home', 3)]).toEqual([2, 3, 2, 0, 3, 0, 3, 0]);
    expect(go('a', 0)).toBeNull();
    // In one column left and right belong to nobody.
    expect(nextFile('ArrowRight', 0, fileRows(files, 1, now), 1, 4)).toBeNull();
  });
});

it('folders stand by name under their parent, and one without its parent at the top', () => {
  const rows = folderRows([{ id: '1', name: 'Umowy' }, { id: '2', name: '2026', parentId: '1' }, { id: '3', name: 'Faktury' }, { id: '4', name: 'Zgubiony', parentId: 'x' }, { id: '5', name: '2025', parentId: '1' }], 'pl');
  expect(rows.map(({ folder, depth }: any) => `${depth} ${folder.name}`)).toEqual(['0 Faktury', '0 Umowy', '1 2025', '1 2026', '0 Zgubiony']);
  expect(rows.map(({ path }: any) => path)).toEqual(['Faktury', 'Umowy', 'Umowy / 2025', 'Umowy / 2026', 'Zgubiony']);
});

it('a place asks for its files, and comes back from the choice of a narrow page', () => {
  expect(placeQuery({ kind: 'recent' }, now)).toEqual({ since: now - 30 * 86_400_000 });
  expect(placeQuery({ kind: 'loose' }, now)).toEqual({ folderId: 'none' });
  for (const place of [{ kind: 'all' }, { kind: 'agent', id: 'project:p:a' }, { kind: 'folder', id: 'f' }]) expect(placeOfKey(placeKey(place))).toEqual(place);
});

it('an SVG of a project is never drawn', () => {
  expect(isPicture({ kind: 'file', from: 'project', mime: 'image/svg+xml' })).toBe(false);
  expect(isPicture({ kind: 'file', from: 'project', mime: 'image/png' })).toBe(true);
});
