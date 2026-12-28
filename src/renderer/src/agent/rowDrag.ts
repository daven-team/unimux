/** Dragging a row of the list of agents: an agent onto another one, into a group, out of it or between two rows. The same as in the list of projects. */
import { useState, type DragEvent, type HTMLAttributes, type RefObject } from 'react';
import type { RowTarget } from '../../../shared/agentGroups';
import { dropZone, scrollDragList, type DropZone } from '../components/listDrag';

const ROW_MIME = 'application/x-unimux-agent-row';

/** Where a block of the list stands: a row with what is under it. */
export type Block =
  | { kind: 'agent'; id: string }
  /** `isOpen`: its agents show, so right under its name is inside it. */
  | { kind: 'group'; id: string; isOpen: boolean }
  /** An agent in a group. The one that leads it stays the first. */
  | { kind: 'member'; id: string; groupId: string; isLead: boolean };

type BlockProps = Pick<HTMLAttributes<HTMLDivElement>, 'onDragOver' | 'onDrop' | 'className'>;
type RowProps = Pick<HTMLAttributes<HTMLDivElement>, 'onDragStart' | 'onDragEnd'> & { draggable?: boolean };

export interface RowDrag {
  isDragging: boolean;
  /** For the row the user takes. */
  row: (block: Block) => RowProps;
  /** For the row with everything under it, where others are dropped. */
  block: (block: Block) => BlockProps;
  /** For the empty space under the rows. */
  end: BlockProps;
  /** For the whole list: the pointer went away with the row. */
  onDragLeave: (e: DragEvent) => void;
}

/** The place under the pointer; null where the dragged row cannot go. */
function targetOf(block: Block, dragged: Block, el: HTMLElement, clientY: number): { id: string; zone: DropZone } | null {
  const row = el.querySelector<HTMLElement>('.list-row') ?? el;
  if (dragged.kind === 'group') {
    if (block.kind === 'member') return dragged.id === block.groupId ? null : { id: block.groupId, zone: 'after' };
    return dragged.id === block.id ? null : { id: block.id, zone: dropZone(row, clientY, false) };
  }
  if (dragged.id === block.id) return null;
  if (block.kind === 'member') return { id: block.id, zone: block.isLead ? 'after' : dropZone(row, clientY, false) };
  const zone = dropZone(row, clientY, true);
  return { id: block.id, zone: block.kind === 'group' && block.isOpen && zone === 'after' ? 'into' : zone };
}

export function useRowDrag(isOn: boolean, scroll: RefObject<HTMLElement | null>, onMove: (id: string, target: RowTarget) => void): RowDrag {
  const [dragged, setDragged] = useState<Block | null>(null);
  const [over, setOver] = useState<{ id: string | null; zone: DropZone } | null>(null);
  const isOurs = (e: DragEvent): boolean => dragged !== null && e.dataTransfer.types.includes(ROW_MIME);
  const stop = (): void => {
    setDragged(null);
    setOver(null);
  };
  const follow = (e: DragEvent, target: { id: string | null; zone: DropZone } | null): void => {
    e.stopPropagation();
    if (scroll.current) scrollDragList(scroll.current, e.clientY);
    if (over?.id !== target?.id || over?.zone !== target?.zone) setOver(target);
    if (!target) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };
  return {
    isDragging: dragged !== null,
    row: (block) => (!isOn ? {} : {
      draggable: true,
      onDragStart: (e) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(ROW_MIME, block.id);
        setDragged(block);
      },
      onDragEnd: stop,
    }),
    block: (block) => ({
      className: [dragged?.id === block.id && 'is-dragging', over?.id === block.id && `is-drop-${over.zone}`].filter(Boolean).join(' ') || undefined,
      onDragOver: (e) => { if (isOurs(e)) follow(e, targetOf(block, dragged!, e.currentTarget, e.clientY)); },
      onDrop: (e) => {
        if (!isOurs(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const target = targetOf(block, dragged!, e.currentTarget, e.clientY);
        stop();
        if (target) onMove(dragged!.id, { kind: target.zone, id: target.id });
      },
    }),
    end: {
      className: over?.id === null ? 'is-drop-end' : undefined,
      onDragOver: (e) => { if (isOurs(e)) follow(e, { id: null, zone: 'after' }); },
      onDrop: (e) => {
        if (!isOurs(e)) return;
        e.preventDefault();
        stop();
        onMove(dragged!.id, { kind: 'end' });
      },
    },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); },
  };
}
