/** One face in the window (faceMoves.ts draws it). Where it stands for an agent that does something, it moves; LiveFace.tsx draws over the large one. */
import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import type { FaceId, Life } from '../../../shared/agentFaces';
import { resolveAppearance } from '../../../shared/appearance';
import { useReducedMotion } from '../reducedMotion';
import { useStore } from '../store';
import { cx } from '../ui/cx';
import { makeFace, type FaceNode } from './faceMoves';
import './face.css';

/** Whether faces that stand for a state move: the user lets them, and the system does not ask for less motion. */
export function useFacesMove(): boolean {
  const { movingFaces } = resolveAppearance(useStore((st) => st.s.settings.appearance));
  const isReduced = useReducedMotion();
  return movingFaces && !isReduced;
}

export interface FaceProps {
  face: FaceId;
  /** `#rrggbb`; the picture has the nearest tint. */
  color: string;
  life?: Life;
  /** A number of px, or a length of CSS. */
  size: number | string;
  moves?: boolean;
  /** It lies over another face: a ring in the colour of the ground parts them. */
  isCutOut?: boolean;
  /** The living one stands in its place. */
  isCovered?: boolean;
}

export function Face({ face, color, life = 'idle', size, moves = false, isCutOut = false, isCovered = false }: FaceProps) {
  const host = useRef<HTMLSpanElement>(null);
  const own = useRef<FaceNode | null>(null);
  const isMoving = useFacesMove() && moves && !isCovered;
  useLayoutEffect(() => {
    const made = makeFace({ pace: 1, moves: false });
    host.current!.append(made.node);
    own.current = made;
    return () => {
      made.end();
      made.node.remove();
    };
  }, []);
  useLayoutEffect(() => own.current!.show({ face, color, life }, '100%'), [face, color, life]);
  useLayoutEffect(() => own.current!.setMoving(isMoving), [isMoving]);
  return (
    <span
      ref={host}
      className={cx('agent-face', isCutOut && 'agent-face--cut-out', isCovered && 'is-covered')}
      style={{ '--face-size': typeof size === 'number' ? `${size}px` : size } as CSSProperties}
    />
  );
}
