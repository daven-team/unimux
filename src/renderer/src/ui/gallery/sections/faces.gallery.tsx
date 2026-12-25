// Gallery: the characters of agents in every mood, size and colour, the agents that come with a provider, groups, the marks of
// states and the picker of a face.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { BUILT_IN_FACES, builtInFace, FACE_IDS, FACE_MOODS, type FaceId } from '../../../../../shared/agentFaces';
import { MARK_PARTS, type MarkKind } from '../../../../../shared/stateMarks';
import { AgentAvatar, AgentAvatarPair, AgentAvatarRow, AVATAR_PX, type AvatarAgent, type AvatarSize } from '../../../agent/AgentAvatar';
import { AgentFace } from '../../../agent/FaceSvg';
import { FacePicker } from '../../../catalog/FacePicker';
import { StatusMark } from '../../../components/StatusMark';
import { FACE_COLORS } from '../../../theme/tokens';
import type { GallerySection } from '../types';

const row: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-6)', marginBottom: 'var(--space-5)' };
const name: CSSProperties = { width: 'calc(var(--space-8) * 3)', color: 'var(--text-secondary)', fontSize: 'var(--text-xs)' };

const colorOf = (i: number): string => FACE_COLORS[(i * 3) % FACE_COLORS.length];
const own = (face: FaceId, i: number): AvatarAgent => ({ provider: 'claude', face, color: colorOf(i), builtin: false });
const builtIns = Object.keys(BUILT_IN_FACES).map((provider): AvatarAgent => {
  const { face, tint } = builtInFace(provider);
  return { provider, face, color: FACE_COLORS[tint - 1], builtin: true };
});

const Row = ({ title, children }: { title: string; children: ReactNode }) => <div style={row}><span style={name}>{title}</span>{children}</div>;

/** The one large face that moves here. */
function Picker() {
  const [face, setFace] = useState<FaceId>('owl');
  const [color, setColor] = useState(FACE_COLORS[0]);
  return (
    <div style={{ ...row, alignItems: 'flex-start' }}>
      <AgentAvatar agent={{ provider: 'claude', face, color, builtin: false }} size="xl" />
      <FacePicker face={face} color={color} onFace={setFace} onColor={setColor} />
    </div>
  );
}

function FacesGallery() {
  return (
    <div>
      <h3 className="ui-gallery-group-title">Picker</h3>
      <Picker />
      <h3 className="ui-gallery-group-title">Moods</h3>
      {FACE_MOODS.map((mood) => (
        <Row key={mood} title={mood}>
          {[64, 20].flatMap((size) => FACE_IDS.map((face, i) => <AgentFace key={`${size}${face}`} face={face} color={colorOf(i)} mood={mood} size={size} />))}
        </Row>
      ))}
      <h3 className="ui-gallery-group-title">Sizes</h3>
      {(['xs', 'sm', 'live', 'md', 'lg'] as AvatarSize[]).map((size) => (
        <Row key={size} title={`${size} ${AVATAR_PX[size]}`}>{FACE_IDS.map((face, i) => <AgentFace key={face} face={face} color={colorOf(i)} size={AVATAR_PX[size]} />)}</Row>
      ))}
      <h3 className="ui-gallery-group-title">Agents of a provider</h3>
      <Row title="md">{builtIns.map((agent) => <AgentAvatar key={agent.provider} agent={agent} size="md" />)}</Row>
      <h3 className="ui-gallery-group-title">Groups</h3>
      <Row title="pair">{(['sm', 'md', 'lg'] as const).map((size) => <AgentAvatarPair key={size} agents={FACE_IDS.map(own)} size={size} />)}</Row>
      <Row title="row of helpers"><AgentAvatarRow agents={FACE_IDS.map(own)} /><AgentAvatarRow agents={FACE_IDS.map(own)} size="live" /></Row>
      <h3 className="ui-gallery-group-title">States</h3>
      <Row title="marks">{(Object.keys(MARK_PARTS) as MarkKind[]).map((kind) => <StatusMark key={kind} kind={kind} label={kind} />)}</Row>
      {(['md', 'sm'] as const).map((size) => (
        <Row key={size} title={`on a face, ${size}`}>{(Object.keys(MARK_PARTS) as MarkKind[]).map((kind, i) => <AgentAvatar key={kind} agent={builtIns[i]} size={size} mark={kind} />)}</Row>
      ))}
    </div>
  );
}

export const section: GallerySection = { id: 'faces', title: 'Faces and states', render: () => <FacesGallery /> };
