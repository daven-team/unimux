/** One face as its picture. Where one may be alive, LiveFace.tsx draws over it. */
import { facePicture, plainFace, type FaceId, type FaceMood } from '../../../shared/agentFaces';
import { cx } from '../ui/cx';
import './facePicture.css';

export interface FacePictureProps {
  face: FaceId;
  /** `#rrggbb`; the picture has the nearest tint. */
  color: string;
  mood?: FaceMood;
  size: number;
  /** It lies over another face: a ring in the colour of the ground parts them. */
  isCutOut?: boolean;
  /** The living one stands in its place. */
  isCovered?: boolean;
}

// Decoded with the frame that shows it, or a face would blink when its mood changes.
export const FacePicture = ({ face, color, mood, size, isCutOut = false, isCovered = false }: FacePictureProps) => (
  <img
    className={cx('agent-face', isCutOut && 'agent-face--cut-out', isCovered && 'is-covered')}
    src={`/desk/${facePicture({ face, color, mood })}`}
    width={size}
    height={size}
    alt=""
    decoding="sync"
    draggable={false}
    onError={({ currentTarget: image }) => {
      const plain = plainFace(color);
      if (image.src !== plain) image.src = plain;
    }}
  />
);
