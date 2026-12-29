// @vitest-environment jsdom
// The face that the window and the pages of the desktop share (agent/faceMoves.ts). The pages themselves: test/desk-pages.test.ts.
import { beforeEach, describe, expect, it } from 'vitest';
import { makeFace, type FaceView } from '../src/renderer/src/agent/faceMoves';
import { FACE_COLORS, facePicture, plainFace, type FaceMood, type Life } from '../src/shared/agentFaces';

const color = FACE_COLORS[1];
const view = (life: Life): FaceView => ({ face: 'cat', color, life });
const picture = (mood: FaceMood) => `/desk/${facePicture({ face: 'cat', color, mood })}`;
let arrive: (() => void)[];
const drawn = async () => { arrive.splice(0).forEach((done) => done()); await Promise.resolve(); await Promise.resolve(); };
const image = (node: HTMLElement) => node.firstElementChild as HTMLImageElement;

beforeEach(() => {
  arrive = [];
  HTMLImageElement.prototype.decode = () => new Promise((done) => { arrive.push(done); });
});

describe('a face', () => {
  it('has a picture for everything it does', async () => {
    const { node, show } = makeFace({ pace: 1, moves: true });
    const pictures: Record<string, string | null> = {};
    for (const life of ['idle', 'working', 'thinking', 'listening', 'speaking', 'waiting'] as const) {
      show(view(life), 72);
      await drawn();
      pictures[life] = image(node).getAttribute('src');
    }
    expect(pictures).toEqual({ idle: picture('idle'), working: picture('working'), thinking: picture('working'), listening: picture('idle'), speaking: picture('idle'), waiting: picture('waiting') });
    expect([node.children.length, image(node).alt, image(node).width]).toEqual([1, '', 72]);
  });

  it('takes its size in px or as a length of CSS, also before the next picture is there', async () => {
    const { node, show } = makeFace({ pace: 3, moves: true });
    show(view('idle'), 'var(--face)');
    expect(image(node).style.width).toBe('var(--face)');
    show(view('working'), 20);
    show(view('working'), 32);
    expect(image(node).width).toBe(32);
    await drawn();
    expect([image(node).getAttribute('src'), image(node).width]).toEqual([picture('working'), 32]);
  });

  it('hops for what the user has to know, and never where faces may not move', async () => {
    const hops = async (moves: boolean) => {
      const { node, show } = makeFace({ pace: 3, moves });
      show(view('working'), 20);
      show(view('waiting'), 20);
      await drawn();
      return node.classList.contains('is-up');
    };
    expect([await hops(true), await hops(false)]).toEqual([true, false]);
  });

  it('changes nothing after its end, and is a plain face without its first picture', async () => {
    const { node, show, end } = makeFace({ pace: 3, moves: true });
    show(view('idle'), 20);
    show(view('done'), 20);
    end();
    await drawn();
    expect(image(node).getAttribute('src')).toBe(picture('idle'));
    image(node).dispatchEvent(new Event('error'));
    expect(image(node).getAttribute('src')).toBe(plainFace(color));
  });
});
