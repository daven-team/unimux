/** Moves the camera on the frames of the screen, past React: a pan or a zoom draws nothing anew, it changes the transform of one element. */
import { glide, type Camera } from './camera';

/** A frame that comes late (the window was hidden) goes on as if it were one of these. */
const LONGEST_MS = 48;

export class CameraDriver {
  #now: Camera = { x: 0, y: 0, zoom: 1 };
  #goal: Camera = this.#now;
  #frame = 0;
  #last = 0;

  /** `draw` gets each new place, and at the end the last one once more with `isMoving` false. */
  constructor(private readonly draw: (camera: Camera, isMoving: boolean) => void) {}

  get now(): Camera { return this.#now; }
  /** Where it will be. */
  get goal(): Camera { return this.#goal; }

  /** There on the next frame: the hand is on it. */
  jump(camera: Camera): void {
    this.#goal = camera;
    this.#now = camera;
    this.#start();
  }

  glideTo(camera: Camera): void {
    this.#goal = camera;
    this.#start();
  }

  stop(): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  #start(): void {
    if (this.#frame !== 0) return;
    this.#last = 0;
    this.#frame = requestAnimationFrame(this.#tick);
  }

  readonly #tick = (at: number): void => {
    const ms = this.#last === 0 ? 16 : Math.min(LONGEST_MS, at - this.#last);
    this.#last = at;
    const isThere = this.#now === this.#goal;
    if (!isThere) this.#now = glide(this.#now, this.#goal, ms);
    this.draw(this.#now, !isThere);
    this.#frame = isThere ? 0 : requestAnimationFrame(this.#tick);
  };
}
