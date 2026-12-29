// What happens on the start screen: the logo springs up, the name comes under it, and four plush faces look out from behind it,
// blink and look at the logo. When it leaves, they look after it, hop and are gone. The browser moves all of it by itself, by
// transform and opacity: meanwhile the page loads the app and has no time to draw.
import { EYE_COLOR, EYE_SPOTS, FACE_PICTURES } from '../../../shared/facePictures.gen';
import { guests } from './openingFaces';

/** Beside the logo, in its widths from middle to middle; how far it leans; when it comes. */
const PLACES = [[-.63, .06, -13, 220], [.64, .02, 12, 270], [-.31, -.6, -7, 320], [.33, -.62, 9, 370]] as const;
/** Of the width of the logo. */
const FACE_SIZE = .66;
const NAME = 'unimux';
/** From here on everybody is there, and the logo may go. */
export const PLAY_MS = 800;

const SPRING = 'cubic-bezier(.3, 1.45, .5, 1)';
const SOFT = 'cubic-bezier(.2, .8, .2, 1)';

function box(css: string, parent: Element, tag = 'div'): HTMLElement {
  const el = document.createElement(tag);
  el.style.cssText = css;
  parent.append(el);
  return el;
}
const FILLS = 'position: absolute; inset: 0;';

/** `place`: the box of the logo, which flies later. Returns what happens when it does. */
export function playOpening(place: HTMLElement): () => Animation[] {
  place.firstElementChild!.animate([
    { transform: 'scale(.6)', opacity: 0, easing: SOFT }, { transform: 'scale(1.09, 1.07)', opacity: 1, offset: .5, easing: 'ease-in-out' },
    { transform: 'scale(.97, .98)', opacity: 1, offset: .75, easing: 'ease-in-out' }, { transform: 'none', opacity: 1 },
  ], { duration: 400, fill: 'backwards' });
  // Another box as large as the logo and in the same place, behind it.
  const stage = document.createElement('div');
  stage.style.cssText = `${place.style.cssText}; pointer-events: none`;
  place.before(stage);

  const name = box('position: absolute; top: 122%; left: 50%; translate: -50% 0; white-space: nowrap; font: 600 max(20px, min(3.74vmin, 38.7px))/1.2 var(--font-ui); letter-spacing: -.01em; color: var(--text-primary)', stage);
  [...NAME].forEach((letter, i) => {
    const el = box('display: inline-block', name, 'span');
    el.textContent = letter;
    el.animate([{ transform: 'translateY(60%) scale(.7)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 200 + i * 28, duration: 280, easing: SPRING, fill: 'backwards' });
  });

  const seated = guests().map(([face, tint], i) => {
    const [x, y, lean, at] = PLACES[i];
    const stands = `rotate(${lean}deg)`;
    const seat = box(`position: absolute; left: ${(.5 + x - FACE_SIZE / 2) * 100}%; top: ${(.5 + y - FACE_SIZE / 2) * 100}%; width: ${FACE_SIZE * 100}%; height: ${FACE_SIZE * 100}%; visibility: hidden; transform: ${stands}`, stage);
    const hidden = `translate(${(-x * .8 / FACE_SIZE) * 100}%, ${(-y * .8 / FACE_SIZE) * 100}%) scale(.7)`;
    seat.animate([{ transform: hidden, opacity: 0 }, { opacity: 1, offset: .12 }, { transform: stands, opacity: 1 }], { delay: at, duration: 330, easing: SPRING, fill: 'backwards' });
    const body = box(`${FILLS} transform-origin: 50% 92%`, seat);
    const picture = box('position: absolute; width: 100%; height: 100%', body, 'img') as HTMLImageElement;
    // Never eyes without a body.
    picture.onload = () => { seat.style.visibility = ''; };
    picture.onerror = () => seat.remove();
    picture.alt = '';
    picture.src = `/desk/faces/${FACE_PICTURES}/${face}-${tint}.webp`;
    const [left, right, top, width, height, aside] = EYE_SPOTS[face];
    const gaze = box(FILLS, body);
    const lids = box(`${FILLS} transform-origin: 50% ${top + height / 2}%`, gaze);
    for (const from of [left, right]) box(`position: absolute; left: ${from}%; top: ${top}%; width: ${width}%; height: ${height}%; border-radius: 99px; background: ${EYE_COLOR}`, lids);
    const to = (sideways: number, down: number): string => `translate(${sideways * aside}%, ${down * aside * .75}%)`;
    const [side, isAbove] = [Math.sign(x), y < -.3];
    const away = to(side * .8, isAbove ? -.8 : 0);
    const toLogo = to(-side * .9, isAbove ? .8 : .3);
    // Away, at you, at the logo. As long as the app takes, again and again.
    gaze.animate([
      { transform: away }, { transform: away, offset: .28 }, { transform: 'none', offset: .33 }, { transform: 'none', offset: .56 },
      { transform: toLogo, offset: .61 }, { transform: toLogo, offset: .95 }, { transform: away },
    ], { delay: at - 60, duration: 1400, iterations: Infinity, fill: 'backwards' });
    lids.animate([{ transform: 'none' }, { transform: 'scaleY(.12)', offset: .05 }, { transform: 'none', offset: .1 }, { transform: 'none' }], { delay: at + 340 + i * 45, duration: 1500, iterations: Infinity });
    return { body, gaze, after: to(-.9, -.9) };
  });

  return () => [
    name.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px)' }], { duration: 140, easing: 'ease-in', fill: 'forwards' }),
    ...seated.flatMap(({ body, gaze, after }, i) => [
      gaze.animate([{ transform: after }], { duration: 60, fill: 'forwards' }),
      body.animate([
        { transform: 'none', opacity: 1, easing: 'ease-out' }, { transform: 'translateY(-22%) scale(.96, 1.06)', opacity: 1, offset: .42, easing: 'ease-in' }, { transform: 'translateY(60%) scale(.5)', opacity: 0 },
      ], { delay: 50 + i * 25, duration: 280, fill: 'both' }),
    ]),
  ];
}
