import { beforeEach, describe, expect, it, vi } from 'vitest';
import { areaOf, gripAt, moveArea, placeBar, pullArea, toPage, toPicture, windowAt } from '../src/renderer/src/screen/area';
import { drawMarks, fontOf, markOf, placeText, unitOf, type Mark } from '../src/renderer/src/screen/marks';
import { BEGIN, isFixed, move, onKey, press, put, release, undo, write, type Ground, type Work } from '../src/renderer/src/screen/steps';
import { MARK_INK } from '../src/shared/screenPicture';

const picture = { width: 2400, height: 1500 };
/** The page of a display at 150 % where the texts of Windows are 125 %: no whole number anywhere. */
const view = { width: 1280, height: 800 };

describe('the chosen part of the screen', () => {
  it('is counted in the pixels of the picture, whatever the scale of the display', () => {
    expect(toPicture({ x: 640, y: 400 }, view, picture)).toEqual({ x: 1200, y: 750 });
    expect(toPicture({ x: -5, y: 9000 }, view, picture)).toEqual({ x: 0, y: 1500 });
    expect(toPage({ x: 1200, y: 750, width: 600, height: 300 }, view, picture)).toEqual({ x: 640, y: 400, width: 320, height: 160 });
  });

  it('has only whole pixels that lie in what was drawn, from any corner', () => {
    expect(areaOf({ x: 10.2, y: 20.8 }, { x: 50.9, y: 60.1 })).toEqual({ x: 11, y: 21, width: 39, height: 39 });
    expect(areaOf({ x: 50.9, y: 60.1 }, { x: 10.2, y: 20.8 })).toEqual({ x: 11, y: 21, width: 39, height: 39 });
    expect(areaOf({ x: 10, y: 10 }, { x: 40, y: 12 })).toBeNull();
  });

  it('is the front window under a click, and the display on the desktop', () => {
    const windows = [{ x: 100, y: 100, width: 300, height: 200 }, { x: 50, y: 50, width: 900, height: 700 }, { x: 1000, y: 0, width: 2, height: 2 }];
    expect(windowAt({ x: 150, y: 150 }, windows, picture)).toEqual(windows[0]);
    expect(windowAt({ x: 400, y: 150 }, windows, picture), 'its right edge is not in it').toEqual(windows[1]);
    const whole = { x: 0, y: 0, ...picture };
    for (const at of [{ x: 2000, y: 1400 }, { x: 1000, y: 0 }, null]) expect(windowAt(at, windows, picture)).toEqual(whole);
  });

  it('changes at its sides and corners and stays in the picture', () => {
    const area = { x: 100, y: 100, width: 200, height: 100 };
    const grips = [[100, 100], [200, 96], [306, 150], [300, 206], [200, 150], [320, 150]].map(([x, y]) => gripAt(area, { x, y }, 8));
    expect(grips).toEqual(['nw', 'n', 'e', 'se', 'in', 'out']);
    expect(pullArea(area, 'nw', { x: -500, y: 20.4 }, picture)).toEqual({ x: 0, y: 120, width: 300, height: 80 });
    expect(pullArea(area, 'e', { x: -500, y: 40 }, picture), 'a side never passes the other one').toEqual({ ...area, width: 8 });
    expect(pullArea(area, 'se', { x: 9000, y: 9000 }, picture)).toEqual({ x: 100, y: 100, width: 2300, height: 1400 });
    expect(moveArea(area, { x: -9000, y: 9000 }, picture)).toEqual({ ...area, x: 0, y: 1400 });
  });
});

describe('the bar', () => {
  const bar = { width: 400, height: 48 };
  it('stands under the area, over it, or in it, always on the page', () => {
    expect(placeBar({ x: 500, y: 100, width: 300, height: 200 }, bar, view)).toEqual({ x: 400, y: 308 });
    expect(placeBar({ x: 500, y: 400, width: 300, height: 380 }, bar, view)).toEqual({ x: 400, y: 344 });
    expect(placeBar({ x: 0, y: 0, ...view }, bar, view), 'the whole display').toEqual({ x: 872, y: 744 });
    expect(placeBar({ x: 0, y: 100, width: 60, height: 60 }, bar, view).x).toBe(8);
    expect(placeBar({ x: 0, y: 0, width: 300, height: 300 }, bar, { width: 320, height: 300 }), 'no room at all').toEqual({ x: 8, y: 244 });
  });
});

const box: Mark = { tool: 'box', color: 'red', from: { x: 1, y: 1 }, to: { x: 90, y: 60 } };

describe('the keys', () => {
  const under = { x: 5, y: 5, width: 50, height: 40 };
  const key = (work: Work, name: string, more: object = {}) => onKey(work, { key: name, isMod: false, isShift: false, ...more }, under, picture);
  const chosen: Work = { ...BEGIN, area: { x: 100, y: 100, width: 200, height: 100 } };
  const typing: Work = { ...chosen, marks: [box], typed: { from: { x: 1, y: 2 }, at: { x: 1, y: 2 }, scale: 1, text: ' Tu błąd ' } };

  it('Esc goes back one step at a time: the text, the area, the picture', () => {
    const typed = key(typing, 'Escape') as Work;
    expect(typed).toMatchObject({ typed: null, marks: [box, { tool: 'text', text: 'Tu błąd', at: { x: 1, y: 2 }, color: 'red' }] });
    const back = key(typed, 'Escape') as Work;
    expect(back).toMatchObject({ area: null, marks: [] });
    expect(key(back, 'Escape')).toBe('cancel');
  });

  it('Enter takes the window under the pointer, ends a text, and adds', () => {
    expect(key(BEGIN, 'Enter')).toEqual({ ...BEGIN, area: under });
    expect(key(typing, 'Enter')).toMatchObject({ typed: null });
    expect(key(chosen, 'Enter')).toBe('add');
  });

  it('the arrows move the area and Shift changes its size, until something is drawn', () => {
    expect(key(chosen, 'ArrowLeft')).toMatchObject({ area: { x: 99, y: 100, width: 200, height: 100 } });
    expect(key(chosen, 'ArrowDown', { isShift: true })).toMatchObject({ area: { x: 100, y: 100, width: 200, height: 101 } });
    expect(key({ ...chosen, marks: [box] }, 'ArrowLeft')).toBeNull();
    expect(key(BEGIN, 'ArrowLeft')).toBeNull();
    expect(key(typing, 'ArrowLeft'), 'the field has its own').toBeNull();
  });

  it('Ctrl+Z takes the last mark back, and other keys are not ours', () => {
    const two: Work = { ...chosen, marks: [box, { ...box, color: 'black' }] };
    expect(key(two, 'z', { isMod: true })).toMatchObject({ marks: [box] });
    expect([key(chosen, 'z', { isMod: true }), key(two, 'z'), key(typing, 'z', { isMod: true })]).toEqual([null, null, null]);
  });

  it('an empty text leaves nothing, and to undo while typing drops only that text', () => {
    expect(put({ ...typing, typed: { ...typing.typed!, text: '  ' } })).toMatchObject({ typed: null, marks: [box] });
    expect(undo(typing)).toMatchObject({ typed: null, marks: [box] });
    expect([isFixed(chosen), isFixed({ ...chosen, typed: typing.typed }), isFixed(typing)]).toEqual([false, true, true]);
  });
});

describe('the pointer', () => {
  const ground: Ground = { picture: { ...picture, windows: [{ x: 1000, y: 700, width: 600, height: 400 }] }, perPagePixel: 1 };
  const chosen: Work = { ...BEGIN, area: { x: 100, y: 100, width: 200, height: 100 } };
  const [inside, further, outside] = [{ x: 150, y: 150 }, { x: 220, y: 170 }, { x: 1200, y: 800 }];
  const pulled = (work: Work, from: { x: number; y: number }, to: { x: number; y: number }) => move(press(work, from, ground), to, ground);
  const esc = (work: Work) => onKey(work, { key: 'Escape', isMod: false, isShift: false }, chosen.area!, picture) as Work;

  it('chooses with a pull or a click, changes the area at its lines and draws in it', () => {
    expect(release(pulled(BEGIN, inside, further), further, ground)).toEqual({ ...BEGIN, area: { x: 150, y: 150, width: 70, height: 20 } });
    expect(release(press(chosen, outside, ground), outside, ground).area, 'the window there').toEqual(ground.picture.windows[0]);
    expect(release(pulled(chosen, { x: 300, y: 150 }, { x: 340, y: 150 }), { x: 340, y: 150 }, ground)).toEqual({ ...chosen, area: { x: 100, y: 100, width: 240, height: 100 } });
    const drawn = release(pulled(chosen, inside, further), further, ground);
    expect(drawn).toEqual({ ...chosen, marks: [{ tool: 'arrow', color: 'red', from: inside, to: further }] });
    expect(press(drawn, outside, ground), 'the area stays with what is in it').toBe(drawn);
  });

  it('Esc drops only what is being pulled, and the picture can still be used', () => {
    const stroke = esc(pulled(chosen, inside, further));
    expect(stroke).toEqual(chosen);
    expect(release(move(stroke, outside, ground), outside, ground), 'the button comes up later').toEqual(chosen);
    const other = { ...BEGIN, area: { x: 1000, y: 700, width: 200, height: 100 } };
    expect(release(pulled(esc(stroke), { x: 1000, y: 700 }, outside), outside, ground)).toEqual(other);
    expect(esc(pulled(chosen, { x: 300, y: 150 }, { x: 340, y: 150 })), 'a side goes back').toEqual(chosen);
    expect(esc(pulled(BEGIN, inside, further))).toEqual(BEGIN);
  });

  it('other keys wait until its button is up', () => {
    const work = pulled({ ...chosen, marks: [box] }, inside, further);
    for (const [key, isMod] of [['Enter', false], ['z', true], ['ArrowLeft', false]] as const) {
      expect(onKey(work, { key, isMod, isShift: false }, chosen.area!, picture), key).toBeNull();
    }
  });
});

describe('a text', () => {
  const area = { x: 100, y: 100, width: 208, height: 100 };
  /** Ten pixels a letter; the room is 200. */
  const measure = (text: string, unit: number) => text.length * 10 * unit;
  const place = (text: string, x = 150, y = 150) => placeText(text, { x, y }, area, 1, measure);

  it('begins where the user clicked and moves to the left when it would leave the area', () => {
    expect(place('Tu')).toEqual({ at: { x: 150, y: 150 }, scale: 1 });
    expect(place('Tu', 300)).toEqual({ at: { x: 284, y: 150 }, scale: 1 });
    expect(place('Tu', 100, 199)).toEqual({ at: { x: 104, y: 185 }, scale: 1 });
  });

  it('gets smaller once it has the whole width, and never too small to read', () => {
    const { at, scale } = place('x'.repeat(25))!;
    expect(at.x).toBeGreaterThanOrEqual(104);
    expect(at.x + 250 * scale).toBeLessThanOrEqual(304);
    expect(scale).toBeGreaterThan(0.75);
    expect(place('x'.repeat(40))).toBeNull();
  });

  it('takes as much as has room, and never pushes out what stands there', () => {
    const ground: Ground = { picture: { ...picture, windows: [] }, perPagePixel: 1 };
    const begun = press({ ...BEGIN, area, tool: 'text' }, { x: 290, y: 150 }, ground);
    expect(begun.typed).toEqual({ from: { x: 290, y: 150 }, at: { x: 290, y: 150 }, scale: 1, text: '' });
    const full = write(begun, 'x'.repeat(40), ground, measure);
    expect(full.typed!.text).toBe('x'.repeat(33));
    expect(write(full, `y${full.typed!.text}`, ground, measure), 'in front of it').toBe(full);
    expect(write(full, 'Tu', ground, measure).typed, 'back towards the click').toMatchObject({ at: { x: 284, y: 150 }, scale: 1 });
    expect(put(full).marks).toEqual([{ tool: 'text', color: 'red', at: full.typed!.at, scale: full.typed!.scale, text: 'x'.repeat(33) }]);
  });
});

describe('the marks', () => {
  /** What was drawn, in order: the colour and width of each line and fill. */
  function drawnWith(marks: Mark[], unit: number): string[] {
    const did: string[] = [];
    const nothing = () => undefined;
    const pen = {
      beginPath: nothing, moveTo: nothing, lineTo: nothing, quadraticCurveTo: nothing, closePath: nothing, strokeStyle: '', fillStyle: '', lineWidth: 0, lineCap: '', lineJoin: '', font: '', textBaseline: '',
      rect: (...at: number[]) => did.push(`rect ${at}`),
      stroke: () => did.push(`line ${pen.strokeStyle} ${pen.lineWidth}`),
      fill: () => did.push(`fill ${pen.fillStyle}`),
      strokeText: (text: string) => did.push(`edge ${text} ${pen.strokeStyle}`),
      fillText: (text: string) => did.push(`text ${text} ${pen.fillStyle} ${pen.font}`),
    };
    drawMarks(pen, marks, unit);
    return did;
  }

  it('have an edge that shows them on a ground of their own colour', () => {
    const { ink, edge } = MARK_INK.red;
    expect(drawnWith([{ ...box, from: box.to, to: box.from } as Mark], 1)).toEqual(['rect 1,1,89,59', `line ${edge} 5`, 'rect 1,1,89,59', `line ${ink} 3`]);
    expect(drawnWith([{ ...box, tool: 'arrow' } as Mark], 2)).toEqual([`line ${edge} 10`, `fill ${edge}`, `line ${ink} 6`, `fill ${ink}`]);
    expect(drawnWith([{ tool: 'text', color: 'yellow', at: { x: 0, y: 0 }, scale: 1, text: 'Tu' }], 1)).toEqual([`edge Tu ${MARK_INK.yellow.edge}`, `text Tu ${MARK_INK.yellow.ink} ${fontOf(1)}`]);
    expect(drawnWith([{ tool: 'text', color: 'yellow', at: { x: 0, y: 0 }, scale: 0.75, text: 'Tu' }], 2)[1]).toContain(fontOf(1.5));
  });

  it('are as thick as the display and the later size of the picture need', () => {
    expect(unitOf({ width: 300, height: 200 }, 1.5)).toBe(1.5);
    expect(unitOf({ width: 3840, height: 2160 }, 1)).toBe(2.4);
  });

  it('are nothing when the pointer hardly moved, but a dot of the pen counts', () => {
    const [a, b, far] = [{ x: 10, y: 10 }, { x: 12, y: 11 }, { x: 60, y: 10 }];
    expect([markOf('arrow', 'red', [a, b], 1), markOf('box', 'red', [a], 1), markOf('text', 'red', [a, far], 1)]).toEqual([null, null, null]);
    expect(markOf('pen', 'black', [a], 1)).toEqual({ tool: 'pen', color: 'black', points: [a] });
    expect(markOf('arrow', 'red', [a, b, far], 1)).toEqual({ tool: 'arrow', color: 'red', from: a, to: far });
  });
});

const toast = vi.fn();
const added = vi.fn();
const field = { focus: vi.fn() };
const content = { attachments: [] as object[], adding: 0 };
vi.mock('../src/renderer/src/store', () => ({ toast: (...args: unknown[]) => toast(...args) }));
vi.mock('../src/renderer/src/i18n', () => ({ tr: (key: string, params: Record<string, string> = {}) => key.replace(/\{(\w+)\}/g, (_, name) => params[name]) }));
vi.mock('../src/renderer/src/agent/composerContent', () => ({ contentOf: () => content, whileReading: (_: string, work: () => Promise<unknown>) => work() }));
vi.mock('../src/renderer/src/agent/composerField', () => ({ composerFieldOf: (key: string) => (key === 't1' ? field : null) }));
vi.mock('../src/renderer/src/agent/pictureCopy', () => ({ MAX_PICTURES: 10, addPasted: (...args: unknown[]) => added(...args), pictureError: (e: Error) => e.message }));
// A computed path keeps tsc (tsconfig.node.json, no jsx) out of the store.
const from = '../src/renderer/src/agent/screenPicture';
const { askScreen }: { askScreen: (key: string) => Promise<void> } = await import(/* @vite-ignore */ from);

describe('a picture of the screen for a message', () => {
  const takeScreen = vi.fn();
  beforeEach(() => {
    for (const fn of [toast, added, field.focus, takeScreen]) fn.mockReset();
    added.mockResolvedValue(undefined);
    content.attachments = [];
    vi.stubGlobal('window', { mc: { takeScreen } });
  });

  it('stands in the composer it was asked for from, with a name and the focus in the field', async () => {
    takeScreen.mockResolvedValue({ png: new Uint8Array([1, 2, 3]) });
    await askScreen('t1');
    const [key, file] = added.mock.calls[0] as [string, File];
    expect([key, file.type, file.size]).toEqual(['t1', 'image/png', 3]);
    expect(file.name).toMatch(/^Zrzut ekranu \d\d\.\d\d\.\d\d\.png$/);
    expect(field.focus).toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('says what went wrong, and nothing when the user closed it', async () => {
    const said = async (answer: Promise<object>) => {
      toast.mockReset();
      takeScreen.mockReturnValue(answer);
      await askScreen('t1');
      return toast.mock.calls[0]?.[0];
    };
    expect(await said(Promise.resolve({ fault: 'cancelled' }))).toBeUndefined();
    expect(await said(Promise.resolve({ fault: 'busy' }))).toBe('Zrzut ekranu jest już otwarty.');
    expect(await said(Promise.resolve({ fault: 'failed' }))).toBe('Nie udało się zrobić zrzutu ekranu.');
    expect(await said(Promise.reject(new Error('gone')))).toBe('Nie udało się zrobić zrzutu ekranu.');
    expect(added).not.toHaveBeenCalled();
    added.mockRejectedValue(new Error('za duży'));
    expect(await said(Promise.resolve({ png: new Uint8Array(1) }))).toBe('za duży');
  });

  it('is not even begun when the message is full', async () => {
    content.attachments = Array(10).fill({});
    await askScreen('t1');
    expect(takeScreen).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('W jednej wiadomości może być najwyżej tyle obrazów: 10.', 'error');
  });
});
