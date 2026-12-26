import { getS } from '../store';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useI18n } from '../i18n';
import { fileDropZoneSide } from '../../../shared/fileDrop';
import { isFileDrag, openFileDrop, readFileDrop } from '../fileDrop';
import { useSplitStore } from '../splitView';
import './fileDropZone.css';

/** A drag that stops sending dragover for this long has left the grid (WebKit gives dragleave no relatedTarget). */
const IDLE_MS = 600;
/** The zone's width: a fifth of the grid or so, never too thin to hit nor wide enough to hide a narrow cell. */
const zoneWidth = (gridWidth: number): number => Math.round(Math.min(240, Math.max(96, gridWidth * 0.22)));

interface ZoneBox { top: number; height: number; left: number; width: number }

/**
 * The strip at the grid's edge that opens dropped files beside the grid (1.2.8). It shows only while files are dragged over the
 * grid area (its parent element); cells keep every drop outside it. It is a fixed box above the cells, so the drop reaches it
 * even over a terminal's canvas; its position is read from the parent when a drag comes in (no layout change of the grid).
 */
export function FileDropZone() {
  const { tr } = useI18n();
  const anchor = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<ZoneBox | null>(null);
  const [over, setOver] = useState(false);
  const swapped = useSplitStore((st) => st.swapped);

  useEffect(() => {
    const area = anchor.current?.parentElement;
    if (!area) return;
    let timer = 0;
    let shown = false;
    const hide = () => {
      window.clearTimeout(timer);
      if (!shown) return;
      shown = false;
      setBox(null);
      setOver(false);
    };
    const onDrag = (e: DragEvent) => {
      // Without a project a folder becomes one.
      if (!e.dataTransfer || !isFileDrag(e.dataTransfer) || getS().activeProjectId === null) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(hide, IDLE_MS);
      if (shown) return;
      const rect = area.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      shown = true;
      setBox({ top: rect.top, height: rect.height, left: rect.left, width: rect.width });
    };
    const onLeave = (e: DragEvent) => {
      const next = e.relatedTarget as Node | null;
      if (next && !area.contains(next)) hide();
    };
    area.addEventListener('dragenter', onDrag, true);
    area.addEventListener('dragover', onDrag, true);
    area.addEventListener('dragleave', onLeave, true);
    // After the drop is handled: removing the zone while the event is still on its way would lose the zone's own drop.
    const finished = () => { window.clearTimeout(timer); timer = window.setTimeout(hide, 0); };
    window.addEventListener('drop', finished, true);
    window.addEventListener('dragend', finished, true);
    return () => {
      area.removeEventListener('dragenter', onDrag, true);
      area.removeEventListener('dragover', onDrag, true);
      area.removeEventListener('dragleave', onLeave, true);
      window.removeEventListener('drop', finished, true);
      window.removeEventListener('dragend', finished, true);
      window.clearTimeout(timer);
    };
  }, []);

  const side = fileDropZoneSide(swapped);
  const width = box ? zoneWidth(box.width) : 0;
  const style: CSSProperties | undefined = box ? { top: box.top, height: box.height, width, left: side === 'left' ? box.left : box.left + box.width - width } : undefined;
  return <>
    <span ref={anchor} hidden />
    {box && <div
      data-testid="file-drop-zone"
      data-side={side}
      data-state={over ? 'over' : undefined}
      className="file-drop-zone"
      style={style}
      role="status"
      onDragEnter={(e) => { e.preventDefault(); setOver(true); }}
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; if (!over) setOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const drop = readFileDrop(e.dataTransfer);
        setBox(null);
        setOver(false);
        if (drop) void openFileDrop(drop, true);
      }}
    >
      <span data-testid="file-drop-zone-label" className="file-drop-zone-label">{tr('Upuść tutaj, by otworzyć obok siatki')}</span>
    </div>}
  </>;
}
