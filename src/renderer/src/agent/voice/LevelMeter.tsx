/** How loud the microphone is, as dots that grow into bars and move to the left. One canvas, drawn by the clock of the screen from
 *  `levels.ts`: React has nothing to do with it. When all is quiet nothing is drawn any more. */
import { useEffect, useRef } from 'react';
import { cx } from '../../ui/cx';
import { levelsNow, onLevels, STEP_MS } from './levels';

const PITCH = 4;
const WIDE = 2;

/** The height of a bar on its way from one level to the next, `part` from 0 to 1. */
export const between = (from: number, to: number, part: number): number => from + (to - from) * (1 - (1 - part) ** 2);

/** How far the picture is on its way to the next level. */
export const partOf = (now: number, at: number): number => Math.min(1, Math.max(0, (now - at) / STEP_MS));

export function LevelMeter({ bars, height = 20, className }: { bars: number; height?: number; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const width = bars * PITCH - (PITCH - WIDE);
  useEffect(() => {
    const own = canvas.current;
    const pen = own?.getContext?.('2d');
    // Where nothing may move the state stands in words (voiceTalk.css, voiceApp.css).
    if (!own || !pen || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    let frame = 0;
    let color = '';
    const draw = (now: number): void => {
      frame = 0;
      const scale = window.devicePixelRatio || 1;
      const [wide, high] = [Math.round(width * scale), Math.round(height * scale)];
      if (own.width !== wide || own.height !== high || !color) {
        [own.width, own.height] = [wide, high];
        ({ color } = getComputedStyle(own));
      }
      const { levels, at } = levelsNow();
      const part = partOf(now, at);
      pen.setTransform(scale, 0, 0, scale, 0, 0);
      pen.clearRect(0, 0, width, height);
      pen.fillStyle = color;
      pen.beginPath();
      // One more than there is room for: it leaves on the left while the newest comes in on the right.
      for (let i = 0; i <= bars; i++) {
        const place = levels.length - bars - 1 + i;
        const level = i === bars ? between(0, levels[place], part) : levels[place];
        const tall = WIDE + (height - WIDE) * level;
        pen.roundRect((i - part) * PITCH, (height - tall) / 2, WIDE, tall, WIDE / 2);
      }
      pen.fill();
      if (part < 1 || levels.slice(-bars - 1).some((level) => level > 0)) frame = requestAnimationFrame(draw);
    };
    const wake = (): void => { if (!frame) frame = requestAnimationFrame(draw); };
    // The colour of the text is another one in the other theme, and only from the second frame after this on.
    let later = 0;
    const theme = window.matchMedia?.('(prefers-color-scheme: light)');
    const onTheme = (): void => {
      later = requestAnimationFrame(() => {
        color = '';
        wake();
      });
    };
    theme?.addEventListener('change', onTheme);
    const off = onLevels(wake);
    wake();
    return () => {
      off();
      theme?.removeEventListener('change', onTheme);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(later);
    };
  }, [bars, height, width]);
  return <canvas ref={canvas} className={cx('voice-meter-live', className)} style={{ width, height }} aria-hidden="true" />;
}
