/**
 * unimux on the desktop: the dock at the edge of the screen, the island at the top and the small chat. Rust collects and
 * sends whole views; the pages draw them (`unimux-app/src/desk`, `src/renderer/src/desk`). Rust reads the same shapes in
 * `desk/view.rs`; `test/fixtures/desk-views.json` keeps both alike. No React and no styles here.
 */
import type { FaceId, FaceMood } from './agentFaces';
import type { Appearance } from './appearance';
import type { Language } from './languages';
import type { NoticeTarget } from './noticeTarget';
import type { ProviderId } from './providers';
import type { AppState } from './stateMarks';
import type { TurnSteps } from './chat';

/** An agent in the dock or on the island. */
export interface DeskFace {
  face: FaceId;
  /** `#rrggbb`. */
  color: string;
  mood: FaceMood;
}

// ---- the dock ----

export type DeskEdge = 'left' | 'right';

/** One face of the dock. */
export interface DeskSeat extends DeskFace {
  /** Names the seat in messages of the page: never an id of a chat or a cell. */
  key: string;
  name: string;
  pinned?: true;
  state: AppState;
  /** Unread answers of a `done` seat. */
  count?: number;
  /** The name and the state in words, for the tooltip and the screen reader. */
  label: string;
}

export interface DeskDock {
  edge: DeskEdge;
  /** Behind the edge: only the handle shows. */
  tucked: boolean;
  /** In their order, at most 8. */
  seats: DeskSeat[];
  /** The agents that have no seat of their own. */
  more: number;
  /** Agents in terminals; null without any. */
  terminals: { waiting: number; working: number; label: string } | null;
  labels: { plus: string; more?: string };
}

// ---- the island ----

export type IslandKind = 'ask' | 'failed' | 'limit' | 'ready' | 'working' | 'rest';

export interface IslandButton {
  /** What a click sends back beside the ticket. */
  n: number;
  label: string;
  hint?: string;
  kind: 'allow' | 'deny' | 'choice' | 'show';
}

/** One request, shown in full. */
export interface IslandCard {
  /** Good for one answer to the request as it is drawn. */
  ticket: string;
  /** What is asked for, above the text. */
  lead?: string;
  text: string;
  /** The text is a command or a path. */
  mono?: true;
  /** There is more than the card shows, so it can only be opened. */
  cut?: true;
  /** What the agent says about it. */
  note?: string;
  state: 'open' | 'sending' | 'failed' | 'done';
  /** The state in words. */
  says?: string;
  buttons: IslandButton[];
}

export interface IslandView {
  /** Grows with every view: an answer to an older one is dropped. */
  v: number;
  /** The language of its texts. */
  lang?: Language;
  kind: IslandKind;
  /** The card, not the pill: only after the pointer rested on it. */
  open?: true;
  /** At most 3. */
  faces: DeskFace[];
  more: number;
  /** Empty for faces and a mark alone. */
  title: string;
  /** What the pill says to a screen reader, when it shows something that is no word. */
  label?: string;
  /** The state in words, after the title. */
  word?: string;
  /** The mark at the end. */
  state?: AppState;
  /** Unread answers of a `done` one. */
  unread?: number;
  place?: string;
  /** "1 z 3". */
  count?: string;
  card?: IslandCard;
  /** The agents that work, at most 4. */
  rows?: { row: number; face?: DeskFace; title: string; line?: string }[];
  /** How many rows are missing, in words. */
  rest?: string;
  /** The label of the button for the menu: of a card, and of a pill under the pointer that has no card. */
  menu?: string;
}

// ---- what the user chose for this computer ----

/** `<data>/desk.json` without its version. Absent means the default; unknown keys stay in the file. */
export interface Behaviour {
  dock?: {
    /** Only `false` is stored. */
    on?: boolean;
    /** Agents that always have a seat, in their order. */
    pins?: string[];
    /** The screen the user dragged it to. */
    screen?: string;
    edge?: DeskEdge;
    /** Its middle, 0 (top) to 1 (bottom) of the free height. */
    offset?: number;
  };
  island?: {
    /** Only `false` is stored. */
    on?: boolean;
    /** Epoch ms. */
    hiddenUntil?: number;
  };
  /** unimux goes on when its window is closed. */
  background?: boolean;
  keepAwake?: 'working' | 'always' | 'never';
  graphics?: 'off';
  backgroundNoticeSeen?: true;
  dockNoticeSeen?: true;
  /** An agent has worked on this computer: the dock may show itself. */
  hasWorked?: true;
}

/** What `behaviour.set` takes: only what changes, null puts a value back to its default. */
export type BehaviourPatch = {
  [K in keyof Behaviour]?: (NonNullable<Behaviour[K]> extends string[] | string | boolean | number
    ? Behaviour[K]
    : { [F in keyof NonNullable<Behaviour[K]>]?: NonNullable<Behaviour[K]>[F] | null }) | null;
};

export interface BehaviourApi {
  get(): Promise<Behaviour>;
  /** Answers with everything as it is now. */
  set(patch: BehaviourPatch): Promise<Behaviour>;
}

// ---- the small chat ----

/** Opens what waits: one place for the dock, the island and the notifications. It only shows, it never answers. */
export type AttentionTarget = NoticeTarget | { kind: 'cell'; cellId: string } | { kind: 'window' };

/** What the small chat knows of the app; it never gets the whole state. */
export interface DeskChatState {
  language: Language | null;
  appearance?: Appearance;
  projects: { id: string; name: string }[];
  agents: { agentRef: string; name: string; provider: ProviderId; icon?: string; color?: string }[];
  providers: { id: ProviderId; name: string; /** Null when nobody knows. */ signedIn: boolean | null }[];
  sendKey?: 'modEnter';
  turnSteps: TurnSteps;
}

export interface DeskApi {
  chatState(): Promise<DeskChatState>;
  openAttention(target: AttentionTarget): Promise<void>;
}

// ---- between Rust and the pages of the dock and the island ----

/** What Rust posts into the page: a whole view and the outline to draw it on, or null to show nothing. */
export interface DeskPost<View> {
  event: 'desk:dock' | 'desk:island';
  view: View | null;
  /** The path of the panel in CSS px, the same outline the window is cut to. */
  path: string;
  /** The box of the panel in the page. */
  box: { x: number; y: number; width: number; height: number };
}

/** All a page may say; anything else is dropped (`desk/view.rs`). */
export type DockWord =
  | { what: 'ready' }
  | { what: 'open'; key: string }
  | { what: 'new' }
  | { what: 'terminals' }
  | { what: 'menu'; key?: string }
  | { what: 'move'; key: string; to: number }
  | { what: 'hover'; on: boolean };

export type IslandWord =
  | { what: 'ready' }
  /** The view is on the screen: from now on its buttons count. */
  | { what: 'drawn'; v: number }
  | { what: 'click'; ticket: string; n: number }
  | { what: 'open'; row?: number }
  /** The size the content needs. */
  | { what: 'size'; v: number; width: number; height: number }
  | { what: 'menu' }
  /** `moved`: since the last view came, so it does not only lie where the view appeared. */
  | { what: 'hover'; on: boolean; moved?: true };
