/** The frozen picture of one display: the user drags over a part of it or clicks a window, draws on it, and adds it to the chat.
 *  Nothing leaves the page before that. */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { MARK_COLORS, MARK_INK, type MarkColor, type ScreenImage } from '../../../shared/screenPicture';
import type { MessageKey } from '../../../shared/i18n';
import { reportError } from '../errorReport';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import type { IconName } from '../ui/icons/registry';
import { useUiText } from '../ui/text';
import { TooltipHost } from '../ui/Tooltip';
import { areaOf, gripAt, placeBar, pullArea, toPage, toPicture, windowAt, type Area, type Grip, type Point, type Size } from './area';
import { drawMarks, fontOf, markOf, TEXT_SIZE, TOOLS, unitOf, type Mark, type Tool } from './marks';
import { BEGIN, isFixed, onKey, put, undo, type Work } from './steps';
import '../ui/Popover.css';
import './screen.css';

const TOOL_LOOK: Record<Tool, { icon: IconName; label: MessageKey }> = {
  arrow: { icon: 'arrow-draw', label: 'Strzałka' },
  box: { icon: 'square', label: 'Ramka' },
  pen: { icon: 'pen', label: 'Pisak' },
  text: { icon: 'text-tool', label: 'Tekst' },
};
const COLOR_NAMES: Record<MarkColor, MessageKey> = { red: 'Czerwony', yellow: 'Żółty', black: 'Czarny' };
/** Pixels of the page: as far as a click may slip, and how near to a line of the area the pointer has it. */
const SLIPS = 4;
const REACH = 8;
const HANDLES: Grip[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

type Pull =
  | { does: 'choose'; from: Point }
  | { does: 'size'; grip: Grip; from: Point; area: Area }
  | { does: 'draw'; points: Point[] };

function useView(): Size {
  const now = (): Size => ({ width: window.innerWidth, height: window.innerHeight });
  const [view, setView] = useState(now);
  useEffect(() => {
    const look = (): void => setView(now());
    window.addEventListener('resize', look);
    return () => window.removeEventListener('resize', look);
  }, []);
  return view;
}

/** The part of the picture with its marks, as a file. */
async function pngOf(picture: HTMLCanvasElement, { x, y, width, height }: Area, marks: readonly Mark[], unit: number): Promise<Uint8Array> {
  const paper = document.createElement('canvas');
  paper.width = width;
  paper.height = height;
  const pen = paper.getContext('2d')!;
  pen.drawImage(picture, x, y, width, height, 0, 0, width, height);
  pen.translate(-x, -y);
  drawMarks(pen, marks, unit);
  const file = await new Promise<Blob | null>((resolve) => { paper.toBlob(resolve, 'image/png'); });
  if (!file) throw new Error('the picture could not be written');
  return new Uint8Array(await file.arrayBuffer());
}

export function ScreenPage({ image, onDrawn }: { image: ScreenImage; onDrawn: () => void }) {
  const tr = useUiText();
  const view = useView();
  const [work, setWork] = useState<Work>(BEGIN);
  const [pointer, setPointer] = useState<Point | null>(null);
  const [pull, setPull] = useState<Pull | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const picture = useRef<HTMLCanvasElement>(null);
  const paper = useRef<HTMLCanvasElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [barAt, setBarAt] = useState<Point | null>(null);

  const { area, marks, tool, color, typed } = work;
  const perPagePixel = image.width / view.width;
  const under = windowAt(pointer, image.windows, image);
  const drawn = pull?.does === 'choose' && pointer ? areaOf(pull.from, pointer) : null;
  const shown = drawn ?? area ?? (pointer ? under : null);
  const unit = unitOf(area ?? image, perPagePixel);

  useLayoutEffect(() => {
    const { width, height, rgba } = image;
    const pixels = new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength);
    picture.current!.getContext('2d')!.putImageData(new ImageData(pixels, width, height), 0, 0);
    onDrawn();
  }, [image, onDrawn]);

  // The marks, the one that is being drawn, and the text as it is typed.
  useLayoutEffect(() => {
    const canvas = paper.current;
    const pen = canvas?.getContext('2d');
    if (!canvas || !pen || !area) return;
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, canvas.width, canvas.height);
    pen.translate(-area.x, -area.y);
    const now = pull?.does === 'draw' ? markOf(tool, color, pull.points, unit) : null;
    const text: Mark | null = typed && { tool: 'text', color, at: typed.at, text: typed.text };
    drawMarks(pen, [...marks, ...[now, text].filter((mark) => mark !== null)], unit);
  }, [area, marks, pull, tool, color, typed, unit]);

  useLayoutEffect(() => {
    if (!area || !bar.current) return setBarAt(null);
    const { offsetWidth: width, offsetHeight: height } = bar.current;
    setBarAt(placeBar(toPage(area, view, image), { width, height }, view));
  }, [area, view, image]);

  useEffect(() => { if (typed) field.current?.focus(); }, [typed?.at]);

  async function add(from: Work): Promise<void> {
    const { area: part, marks: all } = put(from);
    if (!part || isAdding) return;
    setIsAdding(true);
    // Without a picture the window goes too, and the chat says that it failed.
    const png = await pngOf(picture.current!, part, all, unitOf(part, perPagePixel)).catch((error: unknown) => {
      reportError('screen-picture', error);
      return new Uint8Array();
    });
    await window.mc.screen.done(png);
  }

  const latest = useRef({ work, under, isAdding, add });
  latest.current = { work, under, isAdding, add };
  useEffect(() => {
    const onDown = (e: KeyboardEvent): void => {
      const { work: now, under: below, isAdding: isGoing, add: send } = latest.current;
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && isGoing) return void window.mc.screen.cancel();
      // A button that has the focus is pressed by Enter.
      if (isGoing || e.key === 'Enter' && (e.repeat || e.target instanceof HTMLButtonElement)) return;
      const next = onKey(now, { key: e.key, isMod: e.ctrlKey || e.metaKey, isShift: e.shiftKey }, below, image);
      if (next === null) return;
      e.preventDefault();
      if (next === 'cancel') void window.mc.screen.cancel();
      else if (next === 'add') void send(now);
      else setWork(next);
    };
    // What was typed stays when the user goes to the other display.
    const onBlur = (): void => { setPull(null); setWork(put); };
    window.addEventListener('keydown', onDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('blur', onBlur);
    };
  }, [image]);

  const at = (e: PointerEvent): Point => toPicture({ x: e.clientX, y: e.clientY }, view, image);
  const grip = area && pointer && !pull ? gripAt(area, pointer, REACH * perPagePixel) : null;

  function onPointerDown(e: PointerEvent<HTMLDivElement>): void {
    if (e.button !== 0 || isAdding) return;
    // The text field ends by itself where the click is meant for it alone.
    e.preventDefault();
    const from = at(e);
    setPointer(from);
    if (typed) return setWork(put);
    const where = area ? gripAt(area, from, REACH * perPagePixel) : 'out';
    const canChange = !isFixed(work);
    if (where === 'out' && !canChange) return;
    if (where === 'out') setPull({ does: 'choose', from });
    else if (where !== 'in' && canChange) setPull({ does: 'size', grip: where, from, area: area! });
    else if (tool === 'text') return setWork({ ...work, typed: { at: from, text: '' } });
    else setPull({ does: 'draw', points: [from] });
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>): void {
    const to = at(e);
    setPointer(to);
    if (pull?.does === 'size') setWork({ ...work, area: pullArea(pull.area, pull.grip, { x: to.x - pull.from.x, y: to.y - pull.from.y }, image) });
    if (pull?.does === 'draw') setPull({ does: 'draw', points: [...pull.points, to] });
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>): void {
    if (!pull) return;
    const to = at(e);
    setPull(null);
    if (pull.does === 'choose') {
      const isClick = Math.hypot(to.x - pull.from.x, to.y - pull.from.y) < SLIPS * perPagePixel;
      const next = isClick ? windowAt(to, image.windows, image) : areaOf(pull.from, to);
      if (next) setWork({ ...work, area: next });
    } else if (pull.does === 'draw') {
      const mark = markOf(tool, color, pull.points, unit);
      if (mark) setWork({ ...work, marks: [...marks, mark] });
    }
  }

  const hole = shown && toPage(shown, view, image);
  const cursor = pull?.does === 'size' ? pull.grip : pull ? null : grip;
  const isPulled = pull?.does === 'choose' || pull?.does === 'size';
  const cursorOf = (): string => {
    if (!cursor || cursor === 'out') return area && isFixed(work) ? 'default' : 'crosshair';
    if (cursor === 'in' || isFixed(work)) return tool === 'text' ? 'text' : 'crosshair';
    return `${cursor}-resize`;
  };
  return (
    <div className="screen" onContextMenu={(e) => e.preventDefault()} data-testid="screen-page" data-area={area ? `${area.x},${area.y},${area.width},${area.height}` : undefined}>
      <canvas ref={picture} className="screen__picture" width={image.width} height={image.height} />
      <div
        className="screen__dim"
        // The hole is what is chosen, or what a click would take.
        style={hole ? { clipPath: `path(evenodd, "M0 0H${view.width}V${view.height}H0Z M${hole.x} ${hole.y}h${hole.width}v${hole.height}h${-hole.width}Z")` } : undefined}
      />
      {hole ? <div className="screen__frame" style={{ left: hole.x, top: hole.y, width: hole.width, height: hole.height }} /> : null}
      {area && hole ? (
        <canvas ref={paper} className="screen__marks" width={area.width} height={area.height} style={{ left: hole.x, top: hole.y, width: hole.width, height: hole.height }} />
      ) : null}
      {area && hole && !isFixed(work) && pull?.does !== 'draw' && pull?.does !== 'choose' ? HANDLES.map((side) => (
        <span
          key={side}
          className="screen__handle"
          style={{
            left: hole.x + hole.width * (side.includes('w') ? 0 : side.includes('e') ? 1 : 0.5),
            top: hole.y + hole.height * (side.includes('n') ? 0 : side.includes('s') ? 1 : 0.5),
          }}
        />
      )) : null}
      <div
        className="screen__stage"
        style={{ cursor: cursorOf() }}
        data-testid="screen-stage"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => setPull(null)}
        onPointerLeave={() => { if (!pull) setPointer(null); }}
      />
      {typed ? (
        <input
          ref={field}
          className="screen__text"
          aria-label={tr('Tekst')}
          data-testid="screen-text"
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          value={typed.text}
          // The words are drawn on the canvas; the field has only the caret, in the same font and place.
          style={{ left: typed.at.x / perPagePixel, top: typed.at.y / perPagePixel, font: fontOf(unit / perPagePixel), height: TEXT_SIZE * 1.5 * unit / perPagePixel, caretColor: MARK_INK[color].ink }}
          onChange={(e) => setWork({ ...work, typed: { ...typed, text: e.target.value } })}
        />
      ) : null}
      {area || drawn ? null : <p className="ui-popover screen__hint" data-testid="screen-hint">{tr('Zaznacz fragment ekranu albo kliknij okno. Esc zamyka.')}</p>}
      {area ? (
        <div
          ref={bar}
          role="toolbar"
          aria-label={tr('Narzędzia')}
          className="ui-popover screen__bar"
          data-testid="screen-bar"
          // It steps aside while the area changes under it.
          style={{ left: barAt?.x, top: barAt?.y, visibility: barAt && !isPulled ? undefined : 'hidden' }}
          // The keys stay with the picture, and a text that is typed stays open.
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="screen__group">
            {TOOLS.map((one) => (
              <IconButton key={one} icon={TOOL_LOOK[one].icon} label={tr(TOOL_LOOK[one].label)} pressed={tool === one} testId={`screen-tool-${one}`} onClick={() => setWork({ ...put(work), tool: one })} />
            ))}
          </div>
          <div className="screen__group">
            {MARK_COLORS.map((one) => (
              <IconButton key={one} icon={<span className="screen__color" style={{ background: MARK_INK[one].ink }} data-user-color="" />} label={tr(COLOR_NAMES[one])} pressed={color === one} testId={`screen-color-${one}`} onClick={() => setWork({ ...work, color: one })} />
            ))}
          </div>
          <div className="screen__group">
            <IconButton icon="undo" label={tr('Cofnij')} disabled={!isFixed(work)} testId="screen-undo" onClick={() => setWork(undo(work))} />
          </div>
          <div className="screen__group">
            <Button variant="ghost" testId="screen-cancel" onClick={() => void window.mc.screen.cancel()}>{tr('Anuluj')}</Button>
            <Button variant="primary" loading={isAdding} testId="screen-add" onClick={() => void add(work)}>{tr('Dodaj')}</Button>
          </div>
        </div>
      ) : null}
      <p className="screen__said" role="status">{area && !pull ? tr('Zaznaczono {width} na {height}', { width: area.width, height: area.height }) : ''}</p>
      <TooltipHost />
    </div>
  );
}
