/**
 * One face as plain DOM, for the window and for the pages of the desktop alike: no React, no styles of its own. It stays the same
 * element whatever it shows, and another picture comes only once it can be drawn, so there is no moment without a face.
 */
import { facePicture, plainFace, type FaceId, type FaceMood, type Life } from '../../../shared/agentFaces';

export interface FaceView {
  face: FaceId;
  /** `#rrggbb`; the picture has the nearest tint. */
  color: string;
  life: Life;
}

export interface FaceNode {
  node: HTMLElement;
  /** `size`: a number of px, or a length of CSS. */
  show(view: FaceView, size: number | string): void;
  /** Its place is gone: nothing comes into it any more. */
  end(): void;
}

let folder = '/desk/';
/** The page finds the pictures (`facePicture`) in another folder. */
export const facesIn = (own: string): void => { folder = own; };

const HOP_MS = 130;
const HOPS: readonly Life[] = ['waiting', 'done'];

/** The picture of what has none of its own. */
const moodOf = (life: Life): FaceMood => (life === 'thinking' ? 'working' : life === 'listening' || life === 'speaking' ? 'idle' : life);

/** `pace`: it moves with every frame of the screen, or with every third. `moves`: the user lets faces move. */
export function makeFace({ moves }: { pace: 1 | 3; moves: boolean }): FaceNode {
  const node = document.createElement('span');
  let shown: HTMLImageElement | null = null;
  /** The picture it has or waits for, and what it does there. */
  let src = '';
  let life: Life | null = null;
  let isOver = false;

  function sized(image: HTMLImageElement, size: number | string): void {
    if (typeof size === 'number') [image.width, image.height] = [size, size];
    else [image.style.width, image.style.height] = [size, size];
  }

  function make(size: number | string): HTMLImageElement {
    const image = new Image();
    sized(image, size);
    image.alt = '';
    image.decoding = 'sync';
    image.draggable = false;
    image.src = src;
    return image;
  }

  /** Up, and down again: once, when it starts to need the user or is done. */
  function hop(): void {
    // From where it stands now, also when it was put into another part of the page just before.
    void node.offsetWidth;
    node.classList.add('is-up');
    setTimeout(() => node.classList.remove('is-up'), HOP_MS);
  }

  let lastSize: number | string = 0;
  return {
    node,
    show({ face, color, life: next }, size) {
      const wanted = folder + facePicture({ face, color, mood: moodOf(next) });
      const isOther = life !== next;
      life = next;
      lastSize = size;
      if (!shown) {
        src = wanted;
        const first = make(size);
        first.onerror = () => { first.onerror = null; first.src = plainFace(color); };
        node.append(first);
        shown = first;
        return;
      }
      sized(shown, size);
      if (src === wanted) return;
      src = wanted;
      const image = make(size);
      const swap = (): void => {
        // Another view may have come meanwhile.
        if (isOver || src !== wanted) return;
        sized(image, lastSize);
        node.replaceChildren(image);
        shown = image;
        if (moves && isOther && HOPS.includes(next)) hop();
      };
      // One that does not come leaves the face that is there; the next view asks for it again.
      void image.decode().then(swap, () => { if (image.naturalWidth > 0) swap(); else if (src === wanted) src = ''; });
    },
    end() { isOver = true; },
  };
}
