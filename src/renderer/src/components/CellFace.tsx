/** The face of an own agent in the header of its cell. Loaded with the first such cell: a grid without one needs none of it. */
import type { ReactNode } from 'react';
import { useDirectory } from '../agent/agentDirectory';
import { FacePicture } from '../agent/FacePicture';
import { useAgentLooks } from '../catalog/agentLooks';

export default function CellFace({ agentRef, size, children }: { agentRef: string; size: number; /** Until its file was read. */ children: ReactNode }) {
  useAgentLooks([{ agentRef }]);
  const look = useDirectory((d) => d.looks[agentRef]);
  return look ? <FacePicture face={look.face} color={look.color} size={size} /> : children;
}
