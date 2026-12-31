/**
 * The large face of a view: like every other one (Face.tsx), and for a round after something happened, or as long as the pointer
 * is on it, with fur that moves (faceLife.ts). That is one in a window at a time, and none where motion is not wanted.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FaceId, Life } from '../../../shared/agentFaces';
import { cx } from '../ui/cx';
import { Face, useFacesMove } from './Face';
import { startLiveFace, type LiveFaceControl } from './faceLife';

/** The faces that may have fur that moves, the newest last: only that one has. */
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

export function LiveFace({ face, color, life, size }: { face: FaceId; color: string; life: Life; size: number }) {
  const isNewest = useIsNewest();
  const mayMove = useFacesMove();
  const mayLive = isNewest && mayMove;
  const [isLive, setLive] = useState(false);
  const stage = useRef<HTMLSpanElement>(null);
  const control = useRef<LiveFaceControl | null>(null);
  const look = useRef({ face, color, life });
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
    const next = { face, color, life };
    const { current: last } = look;
    look.current = next;
    if (last.face !== face || last.color !== color || last.life !== life) control.current?.show(next);
  }, [face, color, life]);
  return (
    <>
      <Face face={face} color={color} life={life} size={size} moves isCovered={isLive} />
      <span
        ref={stage}
        className={cx('live-face', isLive && 'is-live')} data-testid="live-face"
        onPointerEnter={() => control.current?.setNear(true)}
        onPointerLeave={() => control.current?.setNear(false)}
      />
    </>
  );
}
