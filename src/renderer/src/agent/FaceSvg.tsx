/** One face of `agentFaces.ts` as SVG. Large ones may move: they blink, look around at work and hop once when they need you or are done. */
import { useSyncExternalStore, useEffect, useState, type AnimationEvent, type ReactNode } from 'react';
import { FACE_BOX, faceDrawing, facePalette, FULL_FACE_PX, type FaceId, type FaceMood, type FacePart } from '../../../shared/agentFaces';
import { cx } from '../ui/cx';
import './faceSvg.css';

/** The faces that may move, the newest last: only that one does, so never two in a window. */
let movers: readonly symbol[] = [];
const listeners = new Set<() => void>();
const setMovers = (next: readonly symbol[]): void => {
  movers = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function useIsMover(wants: boolean): boolean {
  const [id] = useState(() => Symbol('face'));
  useEffect(() => {
    if (!wants) return;
    setMovers([...movers, id]);
    return () => setMovers(movers.filter((other) => other !== id));
  }, [wants, id]);
  return useSyncExternalStore(subscribe, () => wants && movers.at(-1) === id);
}

/** The blink ends a round: all its parts begin again. No timer, and nothing is drawn while they wait for their turn. */
function playAgain(e: AnimationEvent<SVGSVGElement>): void {
  if (e.animationName !== 'agent-face-blink') return;
  for (const animation of e.currentTarget.getAnimations?.({ subtree: true }) ?? []) {
    if ((animation as CSSAnimation).animationName !== 'agent-face-hop') animation.currentTime = 0;
  }
}

export interface AgentFaceProps {
  face: FaceId;
  /** `#rrggbb`. */
  color: string;
  mood?: FaceMood;
  size: number;
  canMove?: boolean;
  /** It lies over another face: a ring in the colour of the ground parts them. */
  isCutOut?: boolean;
}

export function AgentFace({ face, color, mood = 'idle', size, canMove = false, isCutOut = false }: AgentFaceProps) {
  const isMoving = useIsMover(canMove);
  const { head, eyes, mouth } = faceDrawing(face, mood, size < FULL_FACE_PX);
  const palette = facePalette(color);
  const draw = (parts: readonly FacePart[]): ReactNode => parts.map(({ d, fill = 'ink', line }, i) => (
    line
      ? <path key={i} d={d} fill="none" stroke={palette.ink} strokeWidth={line} strokeLinecap="round" strokeLinejoin="round" />
      : <path key={i} d={d} fill={palette[fill]} />
  ));
  return (
    <svg
      className={cx('agent-face', isMoving && `agent-face--${mood}`)}
      viewBox={`0 0 ${FACE_BOX} ${FACE_BOX}`}
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      onAnimationEnd={isMoving ? playAgain : undefined}
    >
      {isCutOut && <path className="agent-face__gap" d={head.map(({ d }) => d).join('')} />}
      {draw(head)}
      {isMoving ? <g className="agent-face__look"><g className="agent-face__blink">{draw(eyes)}</g></g> : draw(eyes)}
      {draw(mouth)}
    </svg>
  );
}
