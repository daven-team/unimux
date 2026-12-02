import { describe, expect, it } from 'vitest';
import { fileDragSource, fileDropZoneSide, planFileOpen } from '../src/shared/fileDrop';
import { MAX_DROP_ITEMS, PATH_MIME } from '../src/shared/pathDrop';

describe('which drag is a file drag', () => {
  it('takes the Files tree payload over the text and file entries that come with it', () => {
    expect(fileDragSource([PATH_MIME, 'text/plain'])).toBe('tree');
    expect(fileDragSource(['Files', PATH_MIME])).toBe('tree');
  });

  it('knows a drag from the system file manager', () => {
    expect(fileDragSource(['Files'])).toBe('os');
  });

  it('ignores tab moves, detached windows, snippets and plain text', () => {
    expect(fileDragSource(['application/x-unimux-workspace-tab'])).toBeNull();
    expect(fileDragSource(['application/x-unimux-detached'])).toBeNull();
    expect(fileDragSource(['text/plain'])).toBeNull();
    expect(fileDragSource([])).toBeNull();
    expect(fileDragSource(null)).toBeNull();
  });

  it('reads a DOMStringList-like list too', () => {
    const list = { length: 1, 0: 'Files' } as ArrayLike<string>;
    expect(fileDragSource(list)).toBe('os');
  });
});

describe('which dropped entries open', () => {
  it('opens the files in order and shows the last one beside the grid', () => {
    const plan = planFileOpen([{ kind: 'file', item: 'a' }, { kind: 'file', item: 'b' }, { kind: 'file', item: 'c' }]);
    expect(plan).toEqual({ files: ['a', 'b', 'c'], beside: 'c', folders: 0, missing: 0, cut: false });
  });

  it('skips folders and counts them; the last file goes beside the grid even when a folder comes after it', () => {
    const plan = planFileOpen([{ kind: 'file', item: 'a' }, { kind: 'dir', item: 'src' }, { kind: 'file', item: 'b' }, { kind: 'dir', item: 'docs' }]);
    expect(plan.files).toEqual(['a', 'b']);
    expect(plan.beside).toBe('b');
    expect(plan.folders).toBe(2);
  });

  it('a drop of folders only opens nothing', () => {
    const plan = planFileOpen([{ kind: 'dir', item: 'src' }]);
    expect(plan).toEqual({ files: [], beside: null, folders: 1, missing: 0, cut: false });
  });

  it('counts entries that are gone or unknown', () => {
    const plan = planFileOpen([{ kind: null, item: 'gone' }, { kind: 'file', item: 'a' }]);
    expect(plan.files).toEqual(['a']);
    expect(plan.missing).toBe(1);
  });

  it('caps the drop like a path drop and says so', () => {
    const many = Array.from({ length: MAX_DROP_ITEMS + 5 }, (_, i) => ({ kind: 'file' as const, item: `f${i}` }));
    const plan = planFileOpen(many);
    expect(plan.files).toHaveLength(MAX_DROP_ITEMS);
    expect(plan.beside).toBe(`f${MAX_DROP_ITEMS - 1}`);
    expect(plan.cut).toBe(true);
  });

  it('keeps a cut noticed upstream (the tree payload already capped)', () => {
    expect(planFileOpen([{ kind: 'file', item: 'a' }], { cut: true }).cut).toBe(true);
  });

  it('opens the same file once when a key is given', () => {
    const plan = planFileOpen([{ kind: 'file', item: 'C:\\a.txt' }, { kind: 'file', item: 'C:\\b.txt' }, { kind: 'file', item: 'C:\\a.txt' }], { key: (path) => path });
    expect(plan.files).toEqual(['C:\\a.txt', 'C:\\b.txt']);
    expect(plan.beside).toBe('C:\\b.txt');
  });
});

describe('where the zone sits', () => {
  it('on the side where the tab beside the grid shows', () => {
    expect(fileDropZoneSide(false)).toBe('right');
    expect(fileDropZoneSide(true)).toBe('left');
  });
});
