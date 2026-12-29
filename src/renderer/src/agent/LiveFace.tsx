/** A large face that comes to life over its picture: one in a window at a time, and none where motion is not wanted (faceLife.ts). */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FaceId, FaceMood } from '../../../shared/agentFaces';
import { cx } from '../ui/cx';
import { FacePicture } from './FacePicture';
import { startLiveFace, type LiveFaceControl } from './faceLife';

/** From this size on it looks at the pointer. A smaller one stands in a line of text. */
const LOOKS_FROM_PX = 40;

/** The faces that may be alive, the newest last: only that one is. */
let faces: readonly symbol[] = [];
const listeners = new Set<() => void>();
const setFaces = (next: readonly symbol[]): void => {
  faces = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function useIsNewest(): boolean {
  const [id] = useState(() => Symbol('face'));
  useEffect(() => {
    setFaces([...faces, id]);
    return () => setFaces(faces.filter((other) => other !== id));
  }, [id]);
  return useSyncExternalStore(subscribe, () => faces.at(-1) === id);
}

const REDUCED = '(prefers-reduced-motion: reduce)';
const isReduced = (): boolean => window.matchMedia?.(REDUCED).matches === true;
function onReduced(listener: () => void): () => void {
  const query = window.matchMedia?.(REDUCED);
  query?.addEventListener('change', listener);
  return () => query?.removeEventListener('change', listener);
}

export function LiveFace({ face, color, mood, size }: { face: FaceId; color: string; mood: FaceMood; size: number }) {
  const isNewest = useIsNewest();
  const isStill = useSyncExternalStore(onReduced, isReduced);
  const mayLive = isNewest && !isStill;
  const [isLive, setLive] = useState(false);
  const stage = useRef<HTMLSpanElement>(null);
  const control = useRef<LiveFaceControl | null>(null);
  const isLarge = size >= LOOKS_FROM_PX;
  const look = useRef({ face, color, mood, isLarge });
  useEffect(() => {
    if (!mayLive) return undefined;
    const own = startLiveFace(stage.current!, look.current, setLive);
    control.current = own;
    return () => {
      own.end();
      control.current = null;
      setLive(false);
    };
  }, [mayLive]);
  useEffect(() => {
    const next = { face, color, mood, isLarge };
    const { current: last } = look;
    look.current = next;
    if (last.face !== face || last.color !== color || last.mood !== mood) control.current?.show(next);
  }, [face, color, mood, isLarge]);
  return (
    <>
      <FacePicture face={face} color={color} mood={mood} size={size} isCovered={isLive} />
      <span
        ref={stage}
        className={cx('live-face', isLive && 'is-live', !isLarge && 'live-face--small')}
        onPointerEnter={isLarge ? () => control.current?.setNear(true) : undefined}
        onPointerLeave={isLarge ? () => control.current?.setNear(false) : undefined}
      />
    </>
  );
}
