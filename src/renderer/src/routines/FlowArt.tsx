/** The large quiet drawing behind an empty page of automations: a clock, an agent, the consent of the user and a result, joined by thin lines. */

/** The rounded tile of the grid, `size` wide, around its middle. */
const Tile = ({ x, y, size }: { x: number; y: number; size: number }) =>
  <rect className="automation-art__tile" x={x - size / 2} y={y - size / 2} width={size} height={size} rx={size / 5} />;

export function FlowArt() {
  return (
    <svg className="automation-art" viewBox="0 0 1200 700" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false" data-testid="automation-art">
      <path className="automation-art__link" d="M232 172C420 150 330 90 560 84S800 120 968 168M190 236C176 330 214 360 226 414M302 500C420 600 780 610 898 500M988 420C1010 350 1024 320 1018 240" />
      <Tile x={180} y={176} size={124} />
      <circle className="automation-art__line" cx="180" cy="176" r="32" />
      <path className="automation-art__line automation-art__touch" d="M180 156v20l14 9" />

      <Tile x={236} y={486} size={136} />
      <rect className="automation-art__line" x="204" y="458" width="64" height="56" rx="18" />
      <path className="automation-art__line automation-art__touch" d="M225 481v10M247 481v10" />

      <Tile x={600} y={84} size={76} />
      <path className="automation-art__line" d="M582 76h36M582 92h22" />

      <Tile x={968} y={486} size={136} />
      <path className="automation-art__line automation-art__touch" d="M942 488l18 18 36-40" />

      <Tile x={1022} y={176} size={124} />
      <path className="automation-art__line" d="M994 148h34l22 22v36h-56z" />
      <path className="automation-art__line automation-art__touch" d="M1008 184h28" />
    </svg>
  );
}
