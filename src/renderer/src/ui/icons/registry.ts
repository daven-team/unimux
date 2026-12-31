// Every icon of the app as stroke paths: one entry per concept, drawn on a 16 px grid unless `viewBox: 24` says otherwise.
// `<Icon>` draws them at 12, 14, 16 or 20 px with one 1.5 px stroke (non-scaling, so both grids look alike); `fill: true`
// fills the shape as well (play, stop). Names are kebab-case.

export type IconDef = { d: readonly string[]; viewBox?: 16 | 24; fill?: boolean };

const n = (v: number) => String(Math.round(v * 1000) / 1000);

/** A rectangle (optionally with rounded corners) as one closed path. */
function rect(x: number, y: number, w: number, h: number, r = 0): string {
  if (!r) return `M${n(x)} ${n(y)}H${n(x + w)}V${n(y + h)}H${n(x)}Z`;
  const arc = (ex: number, ey: number) => `A${n(r)} ${n(r)} 0 0 1 ${n(ex)} ${n(ey)}`;
  return `M${n(x + r)} ${n(y)}H${n(x + w - r)}${arc(x + w, y + r)}V${n(y + h - r)}${arc(x + w - r, y + h)}H${n(x + r)}${arc(x, y + h - r)}V${n(y + r)}${arc(x + r, y)}Z`;
}

/** An ellipse (a circle when both radii are equal) as two arcs. */
function ellipse(cx: number, cy: number, rx: number, ry = rx): string {
  return `M${n(cx - rx)} ${n(cy)}a${n(rx)} ${n(ry)} 0 1 0 ${n(2 * rx)} 0a${n(rx)} ${n(ry)} 0 1 0 ${n(-2 * rx)} 0`;
}

const circle = (cx: number, cy: number, r: number) => ellipse(cx, cy, r);
/** A small round dot (grips, "more", status lights): a tiny circle the 1.5 px stroke fills. */
const dot = (x: number, y: number) => circle(x, y, 0.6);

const EYE = ['M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8z', circle(8, 8, 1.8)];
const PIN = ['M6 2.5h4l-.6 3.6 2.1 2.4H4.5l2.1-2.4z', 'M8 8.5v5'];
const PEOPLE = [circle(6, 6, 2.2), 'M2 13c.4-2.2 2-3.4 4-3.4s3.6 1.2 4 3.4M10.5 4.2a2 2 0 0 1 0 3.8M12 9.8c1 .5 1.8 1.6 2 3.2'];
const PLUG = ['M6 2.5v3M10 2.5v3', 'M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0z', 'M8 11v2.5'];
const CLOCK = [circle(8, 8, 5.5), 'M8 5v3l2 1.5'];

export const ICONS = {
  // Basic marks.
  check: { d: ['M3 8.5l3.2 3.2L13 4.8'] },
  plus: { d: ['M8 3v10M3 8h10'] },
  minus: { d: ['M4.5 8h7'] },
  close: { d: ['M4 4l8 8M12 4l-8 8'] },
  'more-horizontal': { d: [dot(3.5, 8), dot(8, 8), dot(12.5, 8)] },
  grip: { d: [dot(5.5, 4), dot(10.5, 4), dot(5.5, 8), dot(10.5, 8), dot(5.5, 12), dot(10.5, 12)] },
  'chevron-down': { d: ['M4 6l4 4 4-4'] },
  'chevron-right': { d: ['M6 4l4 4-4 4'] },
  'chevron-left': { d: ['M10 4L6 8l4 4'] },
  'arrow-left': { d: ['M13 8H3M7 4L3 8l4 4'] },
  'arrow-right': { d: ['M3 8h10M9 4l4 4-4 4'] },
  'arrow-up': { d: ['M8 13V3M4 7l4-4 4 4'] },
  'arrow-down': { d: ['M8 3v10M4 9l4 4 4-4'] },
  'move-up': { d: ['M8 13V3.5M4 7.5l4-4 4 4'] },
  'move-down': { d: ['M8 3v9.5M4 8.5l4 4 4-4'] },
  play: { d: ['M4.5 3v10l8-5z'], fill: true },
  stop: { d: [rect(4, 4, 8, 8, 1)], fill: true },
  pause: { d: [rect(4, 3, 2.6, 10, 0.8), rect(9.4, 3, 2.6, 10, 0.8)], fill: true },

  // Status.
  ok: { d: [circle(8, 8, 5.5), 'M5.6 8.2l1.7 1.7 3.2-3.4'] },
  circle: { d: [circle(8, 8, 5.5)] },
  'circle-dot': { d: [circle(8, 8, 5.5), circle(8, 8, 1.5)] },
  info: { d: [circle(8, 8, 5.5), 'M8 7.4v3.6', dot(8, 5.2)] },
  warning: { d: ['M7.1 3.1a1 1 0 0 1 1.8 0l5 9.1a1 1 0 0 1-.9 1.5H3a1 1 0 0 1-.9-1.5z', 'M8 6.6v3', dot(8, 11.5)] },
  danger: { d: ['M5.7 2.5h4.6l3.2 3.2v4.6l-3.2 3.2H5.7l-3.2-3.2V5.7z', 'M8 5.3v3.3', dot(8, 10.7)] },

  globe: { d: [circle(8, 8, 5.5), 'M2.5 8h11', ellipse(8, 8, 2.4, 5.5)] },

  // Window and layout.
  maximize: { d: [rect(3, 3, 10, 10, 1.5)] },
  restore: { d: [rect(3, 5, 8, 8, 1.5), 'M6 3h6.5A.5.5 0 0 1 13 3.5V10'] },
  grid: { viewBox: 24, d: [rect(3, 3, 7, 7, 1.5), rect(14, 3, 7, 7, 1.5), rect(14, 14, 7, 7, 1.5), rect(3, 14, 7, 7, 1.5)] },
  split: { d: [rect(2, 3, 12, 10, 1.5), 'M8 3v10M3.8 6h2.4M3.8 8.5h2.4'] },
  sidebar: { viewBox: 24, d: [rect(3, 3, 18, 18, 2.5), 'M9 3v18'] },
  'panel-right': { d: [rect(2, 3, 12, 10, 1.6), 'M10 3v10'] },
  collapse: { d: [rect(2, 5, 9, 9, 1.5), 'M5 2h8a1 1 0 0 1 1 1v8M4.5 9.5h4'] },
  'collapse-all': { d: ['M4 3.5l4 3.5 4-3.5M4 12.5L8 9l4 3.5'] },
  'expand-all': { d: ['M4 7l4-3.5L12 7M4 9l4 3.5L12 9'] },
  'resize-corner': { d: ['M13 5.5 5.5 13M13 10l-3 3'] },
  width: { d: ['M2.5 3v10M13.5 3v10M5 8h6M6.5 6 5 8l1.5 2M9.5 6 11 8l-1.5 2'] },
  'open-tab': { d: [rect(2, 3, 12, 10, 1.6), 'M2 6h12M9 9.5l2-2M8.5 7.5h2.5V10'] },
  'pop-out': { d: ['M9.5 2.5h4v4M13.5 2.5 8 8', 'M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3'] },
  'attach-back': { d: ['M2.5 13.5 8 8M8 12V8H4', 'M6.5 2.5h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1.5'] },
  external: { d: ['M6.5 3.5h-3a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-3', 'M9.5 2.5h4v4M13.5 2.5l-6 6'] },

  // Actions.
  refresh: { d: ['M13 8a5 5 0 1 1-1.5-3.5M13 3v3h-3'] },
  // Gets and sends: one arrow each way.
  sync: { d: ['M5 3v10M2.5 10.5 5 13l2.5-2.5', 'M11 13V3M8.5 5.5 11 3l2.5 2.5'] },
  search: { d: [circle(7, 7, 4.5), 'M10.5 10.5L14 14'] },
  'match-case': { d: ['M1.5 12.5 5 3.5l3.5 9M2.7 9.5h4.6', circle(11.9, 10.1, 2.3), 'M14.2 7.5v5'] },
  'whole-word': { d: [circle(4.6, 7.6, 2.1), 'M6.7 5.3v4.4', 'M9.3 2.5v7.2', circle(11.4, 7.6, 2.1), 'M2 13h12'] },
  regex: { d: [dot(3.8, 12.2), 'M10 3v6.4M7.2 4.6l5.6 3.2M12.8 4.6 7.2 7.8'] },
  /** Writing something new: a sheet with a pencil. */
  compose: { d: ['M8 3H4a1.5 1.5 0 0 0-1.5 1.5V12A1.5 1.5 0 0 0 4 13.5h7.5A1.5 1.5 0 0 0 13 12V8', 'M12 2.3l1.7 1.7L8.2 9.5H6.5V7.8z'] },
  edit: { d: ['M10.5 2.5l3 3L6 13H3v-3z'] },
  copy: { d: [rect(5.5, 5.5, 8, 8, 1.5), 'M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5'] },
  duplicate: { d: [rect(5.5, 5.5, 8, 8, 1.5), 'M10.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5M9.5 7.8v3.4M7.8 9.5h3.4'] },
  cut: { d: [circle(4.5, 11.5, 2), circle(11.5, 11.5, 2), 'M6 10 12.5 2.5M10 10 3.5 2.5'] },
  paste: { d: [rect(3.5, 3, 9, 11, 1.5), 'M6 3V2.5a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 .5.5V3M6 7.5h4M6 10.5h2.5'] },
  trash: { d: ['M2.5 4.5h11M6.5 4.5V3a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 .5.5v1.5M4 4.5l.7 8.6a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9l.7-8.6'] },
  archive: { d: [rect(2, 3, 12, 3, 0.8), 'M3 6v6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M6.5 8.7h3'] },
  undo: { d: ['M3 6.5h7a3.5 3.5 0 0 1 0 7H6M5.5 4 3 6.5 5.5 9'] },
  redo: { d: ['M13 6.5H6a3.5 3.5 0 0 0 0 7h4M10.5 4 13 6.5 10.5 9'] },
  upload: { d: ['M8 10.5V2.5M4.5 6 8 2.5 11.5 6M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2'] },
  download: { d: ['M8 2.5v8M4.5 7 8 10.5 11.5 7M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2'] },
  save: { d: ['M12 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V4z', 'M5 2.5V6h5.5V2.5M5 13.5v-4h6v4'] },
  import: { d: ['M8 2.5v7M5 6.5l3 3 3-3M3 11v1.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V11'] },
  capture: { d: ['M2.5 5.5v-2a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2M5.5 8h5M8 5.5v5'] },
  clip: { d: ['M12.8 7.2 7.9 12.1a2.9 2.9 0 0 1-4.1-4.1l5-5a1.9 1.9 0 0 1 2.7 2.7l-4.9 4.9a.9.9 0 0 1-1.3-1.3L9.8 4.8'] },
  // The tools of the picture of the screen.
  pen: { d: ['M2.5 11.5c1.6-3.9 3-7 4.4-6.5 1.6.6-1.7 5.3-.2 5.9 1.3.5 2.4-3.1 3.6-2.6.9.4-.2 2.4.8 2.7.7.2 1.4-.3 2.4-1.2'] },
  'arrow-draw': { d: ['M3 13 13 3M6.5 3H13v6.5'] },
  square: { d: [rect(2.5, 3.5, 11, 9, 1)] },
  'text-tool': { d: ['M3.5 5V3h9v2M8 3v10M6 13h4'] },
  sort: { d: ['M4.5 3v10M2.5 11l2 2 2-2M9 4h4.5M9 8h3.2M9 12h2'] },
  send: { d: ['M13.5 2.5 7 9', 'M13.5 2.5 9.4 13.5 7 9 2.5 6.6z'] },
  reply: { d: ['M6.5 4L3 7.5 6.5 11', 'M3 7.5h6a4 4 0 0 1 4 4V12'] },
  react: { d: [circle(8, 8, 5.5), 'M5.9 9.4a2.6 2.6 0 0 0 4.2 0', dot(6.2, 6.6), dot(9.8, 6.6)] },
  'thumb-up': { d: ['M5.2 7.2v5.6H3.4a.9.9 0 0 1-.9-.9V8.1a.9.9 0 0 1 .9-.9z', 'M5.2 7.2l2.5-4.7a1.5 1.5 0 0 1 1.5 1.7l-.4 2.3h3.3a1.2 1.2 0 0 1 1.2 1.5l-1 3.9a1.2 1.2 0 0 1-1.1.9h-6'] },
  'thumb-down': { d: ['M10.8 8.8V3.2h1.8a.9.9 0 0 1 .9.9v3.8a.9.9 0 0 1-.9.9z', 'M10.8 8.8l-2.5 4.7a1.5 1.5 0 0 1-1.5-1.7l.4-2.3H3.9A1.2 1.2 0 0 1 2.7 8l1-3.9a1.2 1.2 0 0 1 1.1-.9h6'] },
  heart: { d: ['M8 13S2.5 9.8 2.5 6.2A2.9 2.9 0 0 1 8 4.9a2.9 2.9 0 0 1 5.5 1.3C13.5 9.8 8 13 8 13z'] },
  laugh: { d: [circle(8, 8, 5.5), 'M5.2 8.6h5.6a2.8 2.8 0 0 1-5.6 0z', 'M5.4 6.4h1.2M9.4 6.4h1.2'] },
  trace: { d: ['M3 3.5h5M6 8h5M9 12.5h4'] },
  pin: { d: PIN },
  unpin: { d: [...PIN, 'M2.5 2.5l11 11'] },
  link: { d: ['M6.5 9.5l3-3M5 8l-1.5 1.5a2.1 2.1 0 0 0 3 3L8 11M11 8l1.5-1.5a2.1 2.1 0 0 0-3-3L8 5'] },
  eye: { d: EYE },
  'eye-off': { d: ['M6.2 4c.6-.1 1.2-.2 1.8-.2 4 0 6.2 4.2 6.2 4.2s-.6 1.1-1.7 2.2M4.1 5.1C2.6 6.2 1.8 8 1.8 8s2.2 4.2 6.2 4.2c1.3 0 2.4-.4 3.3-1M2.5 2.5l11 11'] },

  // Files and code.
  folder: { viewBox: 24, d: ['M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z'] },
  'folder-plus': { d: ['M8.5 13H3.5A1.5 1.5 0 0 1 2 11.5v-7A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v2', 'M12.5 10v5M10 12.5h5'] },
  file: { d: ['M9.5 2H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5.5z', 'M9 2v4h4M5.5 9h5M5.5 11.5h3'] },
  'file-plus': { d: ['M8.5 14H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h5.5L13 5.5V8', 'M9 2v4h4', 'M12.5 10v5M10 12.5h5'] },
  'note-blank': { d: ['M4 2h5.5L12.5 5v8.5a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5v-11A.5.5 0 0 1 4 2z', 'M9.5 2v3h3'] },
  note: { viewBox: 24, d: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6', 'M8 13h8M8 17h5'] },
  snippet: { viewBox: 24, d: ['m16 18 6-6-6-6', 'm8 6-6 6 6 6'] },
  'code-editor': { d: [rect(2, 2.5, 12, 11, 1.6), 'M6.5 6.5 4.8 8.2l1.7 1.7M9.5 6.5l1.7 1.7-1.7 1.7'] },
  terminal: { viewBox: 24, d: ['m4 17 6-6-6-6', 'M12 19h8'] },
  shell: { d: [rect(1.8, 2.8, 12.4, 10.4, 2), 'M4.6 6.4l2 1.6-2 1.6M8.2 10.2h3'] },
  changelog: { d: ['M3 3.5h10M3 8h10M3 12.5h6', 'M12 10.5v4M10 12.5h4'] },
  checklist: { d: ['M2.5 4l1.3 1.3L6 3M2.5 10l1.3 1.3L6 9M8.5 4.5h5M8.5 10.5h5'] },
  log: { d: ['M5.5 4h8M5.5 8h8M5.5 12h5', dot(2.5, 4), dot(2.5, 8), dot(2.5, 12)] },
  wrap: { d: ['M2.5 4h11M2.5 8h8.5a2.5 2.5 0 0 1 0 5H8.5M2.5 12h3', 'M10 11.2 8.2 13l1.8 1.8'] },
  hash: { d: ['M6 2.5l-1.5 11M11.5 2.5l-1.5 11M3 6h10.5M2.5 10H13'] },
  tag: { d: ['M8.6 2H13a1 1 0 0 1 1 1v4.4a1 1 0 0 1-.3.7l-5.6 5.6a1 1 0 0 1-1.4 0L2.3 9.3a1 1 0 0 1 0-1.4l5.6-5.6a1 1 0 0 1 .7-.3z', dot(11, 5)] },

  // Git.
  branch: { viewBox: 24, d: [circle(6, 4, 2), circle(6, 20, 2), circle(18, 8, 2), 'M6 6v12M18 10c0 6-12 3-12 8'] },
  commit: { d: [circle(8, 8, 2.5), 'M1.5 8h4M10.5 8h4'] },
  diff: { d: ['M5 2.5v6M2 5.5h6M2.5 12h5.5', rect(9.5, 2.5, 4, 11, 1)] },
  // Fetch changes only the remote branches: the arrow of `download` onto a dashed line instead of into the tray.
  fetch: { d: ['M8 2.5v8M4.5 7 8 10.5 11.5 7', 'M2.5 13.5h1.6M7.2 13.5h1.6M11.9 13.5h1.6'] },
  'cloud-upload': { d: ['M4.5 12.5H4a3 3 0 0 1-.4-5.97 4.5 4.5 0 0 1 8.7-.93 3.5 3.5 0 0 1-.3 6.9h-.5', 'M8 14V8.5M5.8 10.5 8 8.3l2.2 2.2'] },

  // Databases.
  database: { viewBox: 24, d: [ellipse(12, 5, 8, 3), 'M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3'] },
  table: { d: [rect(2.5, 3, 11, 10, 1.2), 'M2.5 6.5h11M2.5 9.8h11M6.5 6.5V13'] },
  column: { d: [rect(5, 2.5, 6, 11, 1), 'M5 6h6M5 9.5h6'] },
  function: { d: ['M10.5 2.5c-2 0-2.5 1.2-2.8 3L6.5 13.5M4.5 6.5h5'] },
  sequence: { d: ['M3 4.5h2M3 8h4M3 11.5h6M11 3.5v9M9.5 11l1.5 1.5 1.5-1.5'] },
  bolt: { d: ['M9 1.5L3.5 9h4l-1 5.5 6-7.5h-4z'] },
  star: { d: ['M8 2.2l1.8 3.7 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4-2.9-2.8 4-.6z'] },

  // SSH, machines and identities.
  server: { d: [rect(2.5, 2.5, 11, 4.5, 1.2), rect(2.5, 9, 11, 4.5, 1.2), dot(5, 4.75), dot(5, 11.25)] },
  drive: { d: [rect(2, 5, 12, 6, 1.5), dot(11, 8)] },
  cloud: { d: ['M4.5 12.5a3 3 0 0 1-.4-5.97 4 4 0 0 1 7.7 1.07A2.5 2.5 0 0 1 11.5 12.5z'] },
  home: { d: ['M2.5 7.5 8 3l5.5 4.5M4 6.5V13h3V9.5h2V13h3V6.5'] },
  key: { d: [circle(5.5, 10.5, 3), 'M7.6 8.4 13.5 2.5M11.5 4.5l1.5 1.5M10 6l1.2 1.2'] },
  lock: { d: ['M5.2 7V5.3a2.8 2.8 0 0 1 5.6 0V7', 'M4.2 7h7.6a1 1 0 0 1 1 1v4.4a1 1 0 0 1-1 1H4.2a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z'] },
  password: { d: [rect(1.8, 4, 12.4, 8, 2), dot(5, 8), dot(8, 8), dot(11, 8)] },
  shield: { d: ['M8 1.8 13 3.8v3.8c0 3-2.1 5.4-5 6.6-2.9-1.2-5-3.6-5-6.6V3.8z', 'm5.8 8 1.6 1.6 2.9-3'] },
  user: { d: [circle(8, 5.5, 2.7), 'M2.8 13.6c.6-2.6 2.7-4 5.2-4s4.6 1.4 5.2 4'] },
  people: { d: PEOPLE },
  identity: { d: [rect(1.8, 3, 12.4, 10, 1.8), circle(5.8, 7.2, 1.4), 'M3.8 11c.4-1.1 1.1-1.6 2-1.6s1.6.5 2 1.6M9.5 6.5h2.8M9.5 9h2.2'] },

  // Rail pages, panels and app areas.
  projects: {
    viewBox: 24,
    d: [
      'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z',
      'm2 12.08 9.17 4.17a2 2 0 0 0 1.66 0L22 12.08',
      'm2 17.08 9.17 4.17a2 2 0 0 0 1.66 0L22 17.08',
    ],
  },
  history: { viewBox: 24, d: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5', 'M12 7v5l4 2'] },
  settings: {
    viewBox: 24,
    d: [
      'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
      circle(12, 12, 3),
    ],
  },
  sliders: { d: ['M2.5 4.8h5.6M12.4 4.8h1.1', circle(10.2, 4.8, 1.9), 'M2.5 11.2h1.1M8 11.2h5.5', circle(5.8, 11.2, 1.9)] },
  monitor: { viewBox: 24, d: ['M3 12h4l2.5-6 5 12 2.5-6h4'] },
  bell: { viewBox: 24, d: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'] },
  'bell-off': { viewBox: 24, d: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0', 'M3 3l18 18'] },
  team: { viewBox: 24, d: ['M12 8V4H8', rect(4, 8, 16, 12, 2), 'M2 14h2M20 14h2M15 13v2M9 13v2'] },
  calendar: { d: [rect(2.5, 3.5, 11, 10, 1.6), 'M2.5 7h11M5.5 2v3M10.5 2v3'] },
  palette: { d: ['M8 2.5a5.5 5.5 0 0 0 0 11c.9 0 1.3-.7 1-1.4l-.2-.5c-.3-.9.3-1.7 1.2-1.7h1.5a2 2 0 0 0 2-2c0-3-2.5-5.4-5.5-5.4z', dot(5.3, 7.2), dot(6.9, 4.9), dot(9.7, 5)] },
  library: { d: [rect(2.5, 3, 2.6, 10, 0.6), rect(6.2, 3, 2.6, 10, 0.6), 'M10.2 4.1l2.4-.6 2 9-2.4.6z'] },
  threads: { d: ['M3.5 2.5h7a1 1 0 0 1 1 1V8a1 1 0 0 1-1 1H6.5L4 11V9h-.5a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1z', 'M13.5 6v5.5a1 1 0 0 1-1 1H12v1.8l-2.2-1.8H7'] },
  chat: { d: ['M3.5 3h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5V11h-.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z'] },
  'chat-plus': { d: ['M3.5 3h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5V11h-.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M8 5v4M6 7h4'] },
  compact: { d: ['M13.5 2.5l-4 4M9.5 3.3v3.2h3.2', 'M2.5 13.5l4-4M6.5 12.7V9.5H3.3'] },
  'question-bubble': { d: ['M3.5 3h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5V11h-.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z', 'M6.7 5.7a1.3 1.3 0 1 1 1.9 1.2c-.4.2-.6.4-.6.7', dot(8, 9)] },
  // The voice.
  mic: { d: [rect(6, 2, 4, 7.5, 2), 'M3.8 7.5a4.2 4.2 0 0 0 8.4 0M8 11.7V14'] },
  'mic-off': { d: ['M10 6.5V4a2 2 0 0 0-3.8-.9M6 6v1.5a2 2 0 0 0 3 1.7M3.8 7.5a4.2 4.2 0 0 0 6.6 3.4M12.2 7.5c0 .7-.2 1.4-.5 2M8 11.7V14', 'M2.5 2.5l11 11'] },
  'audio-lines': { d: ['M2.5 7v2M5.2 4.5v7M8 2.5v11M10.8 5v6M13.5 7v2'] },
  hand: { d: ['M5 8.5V4a1 1 0 0 1 2 0M7 7.5V3a1 1 0 0 1 2 0v4.5M9 4a1 1 0 0 1 2 0v4M11 6a1 1 0 0 1 2 0v3.5a4 4 0 0 1-4 4H8.3a4 4 0 0 1-3.2-1.6L2.7 8.7a1 1 0 0 1 1.5-1.3L5 8.5'] },
  volume: { d: ['M2.5 6.2v3.6h2.2L8 12.5v-9L4.7 6.2z', 'M10.3 6a2.8 2.8 0 0 1 0 4M12 4.2a5.4 5.4 0 0 1 0 7.6'] },
  dashboard: { d: [rect(2.5, 2.5, 5, 6, 1), rect(9.5, 2.5, 4, 3.5, 1), rect(9.5, 8, 4, 5.5, 1), rect(2.5, 10.5, 5, 3, 1)] },
  usage: { d: ['M2.5 13.5h11', 'M4.5 11V8M8 11V4.5M11.5 11V6.5'] },
  schedule: { d: CLOCK },
  workflows: { d: [rect(2, 2.5, 4, 3, 1), rect(10, 2.5, 4, 3, 1), rect(10, 10.5, 4, 3, 1), 'M6 4h4M4 5.5v4.5a2 2 0 0 0 2 2h4'] },
  skills: { d: ['M7 2.5l1.3 3.4 3.4 1.3-3.4 1.3L7 11.9 5.7 8.5 2.3 7.2l3.4-1.3z', 'M12.5 10.5v3M11 12h3'] },
  mcp: { d: PLUG },
  agent: { d: [rect(3, 5, 10, 8, 2), 'M8 5V3', dot(8, 2.4), dot(6, 9), dot(10, 9)] },

  // Settings sections (the ones no other entry names): users, plug and clock share the drawings of people, mcp and schedule.
  keyboard: { d: [rect(1.5, 4, 13, 8, 1.5), dot(4.2, 6.6), dot(6.7, 6.6), dot(9.3, 6.6), dot(11.8, 6.6), 'M5 9.6h6'] },
  plug: { d: PLUG },
  users: { d: PEOPLE },
  sparkle: { d: ['M8 2l1.5 4.5L14 8l-4.5 1.5L8 14l-1.5-4.5L2 8l4.5-1.5z'] },
  layout: { d: [rect(2.5, 2.5, 11, 11, 1.5), 'M2.5 6h11M6.5 6v7.5'] },
  clock: { d: CLOCK },
  chart: { d: ['M2.5 2.5v11h11', 'M4.5 10.5l3-3.5 2 2 3.5-4.5'] },
} satisfies Record<string, IconDef>;

export type IconName = keyof typeof ICONS;
