/**
 * unimux on the desktop: the dock at the edge of the screen, the island at the top and the small chat. Rust collects and
 * sends whole views; the pages draw them (`unimux-app/src/desk`, `src/renderer/src/desk`). Rust reads the same shapes in
 * `desk/view.rs`; `test/fixtures/desk-views.json` keeps both alike. No React and no styles here.
 */
import type { FaceId, FaceMood } from './agentFaces';
import type { Appearance } from './appearance';
import type { Language } from './languages';
import type { NoticeTarget } from './noticeTarget';
import type { ProviderId, ProviderView } from './providers';
import type { AppState } from './stateMarks';
import type { Attachment, TurnSteps } from './chat';
import type { Microphone, SpeechLanguage } from './voice';

/** What an agent does in a running turn (`unimux_chat::Doing`). */
export type Doing = 'think' | 'read' | 'write' | 'run' | 'web';
/** The small sign beside a face, never on it. */
export type DeskSign = Doing | 'ask' | 'done' | 'error' | 'limit';

/** An agent in the dock or on the island. */
export interface DeskFace {
  face: FaceId;
  /** `#rrggbb`. */
  color: string;
  mood: FaceMood;
  sign?: DeskSign;
}

// ---- the dock ----

export type DeskEdge = 'left' | 'right';

/** One face of the dock. */
export interface DeskSeat extends DeskFace {
  /** Names the seat in messages of the page: never an id of a chat or a cell. */
  key: string;
  name: string;
  /** The provider of an agent that comes with it: its small mark is drawn. */
  provider?: ProviderId;
  pinned?: true;
  state: AppState;
  /** Unread answers of a `done` seat. */
  count?: number;
  /** The name and the state in words, for the tooltip and the screen reader. */
  label: string;
}

export interface DeskDock {
  edge: DeskEdge;
  /** Behind the edge: only the handle shows, or the agent of `peek`. */
  tucked: boolean;
  /** On its way behind the edge. */
  leaving?: true;
  /** The seat that waits for the user and looks out from the edge: the key of an agent, or `terminals`. */
  peek?: string;
  /** In their order, at most 8: the pinned ones first. */
  seats: DeskSeat[];
  /** The agents that have no seat of their own. */
  more: number;
  /** Agents in terminals; null without any. */
  terminals: { waiting: number; working: number; label: string } | null;
  /** A line beside the dock for some seconds: `hide` is its button; `alone`: the dock itself is gone already. */
  note?: { text: string; hide?: string; alone?: true };
  /** The seat whose chat is open beside the dock: the key of an agent, or `new` for the plus. */
  open?: string;
  /** `open`: what a screen reader says of that seat. */
  labels: { plus: string; more?: string; menu: string; open?: string };
}

// ---- the island ----

export type IslandKind = 'ask' | 'failed' | 'limit' | 'ready' | 'working' | 'control' | 'rest';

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

export interface IslandRow {
  row: number;
  face?: DeskFace;
  title: string;
  line?: string;
  /** What only a picture says, for a screen reader. */
  word?: string;
  /** The answers in this chat that nobody read. */
  count?: number;
  /** The label of the button that stops the agent. */
  stop?: string;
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
  /** Without a title the agents that are not among the faces, with one the other things there are to say. */
  more: number;
  /** Empty for faces and a mark alone. */
  title: string;
  /** What the pill says to a screen reader, when it shows something that is no word. */
  label?: string;
  /** The state in words, after the title. */
  word?: string;
  /** Its mark, drawn when no face has a sign. */
  state?: AppState;
  place?: string;
  card?: IslandCard;
  /** Who else has something to say, the agents that work and the chats with answers nobody read, at most 5. */
  rows?: IslandRow[];
  /** How many rows are missing, in words. */
  rest?: string;
  /** Limits near their end, and what is planned next. */
  facts?: { title: string; line: string }[];
  /** The buttons at the end of the card. They are counted on from the rows, and pressed like one. */
  tools?: { row: number; title: string }[];
  /** The pill at rest: the answers nobody read. */
  count?: number;
  /** The label of the button for the menu. */
  menu?: string;
  /** The button that stops an agent in a program of this computer, and the key that does the same. */
  stop?: { label: string; key?: string };
  /** It has grown into a chat, which lies in it. Of the rest only the pill of the control is drawn, as a line above it. */
  chat?: true;
}

// ---- what the user chose for this computer ----

/** `<data>/desk.json` without its version. Absent means the default; unknown keys stay in the file. */
export interface Behaviour {
  dock?: {
    /** Only `false` is stored. */
    on?: boolean;
    /** Agents that always have a seat, in their order. Absent: nobody chose any; empty: the user wants none. */
    pins?: string[];
    /** The screen the user dragged it to. */
    screen?: string;
    edge?: DeskEdge;
    /** Its middle, 0 (top) to 1 (bottom) of the free height. */
    offset?: number;
    /** It goes behind the edge while a window needs its place. Only `true` is stored. */
    autoHide?: boolean;
    /** Epoch ms. */
    hiddenUntil?: number;
  };
  island?: {
    /** Only `false` is stored. */
    on?: boolean;
    /** Epoch ms. */
    hiddenUntil?: number;
    /** `main` or the name of a display; absent: all of them. */
    screens?: string;
  };
  /** unimux goes on when its window is closed. */
  background?: boolean;
  keepAwake?: 'working' | 'always' | 'never';
  graphics?: 'off';
  backgroundNoticeSeen?: true;
  dockNoticeSeen?: true;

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

/** An agent as its file says it, or a built-in one; what the file leaves open is filled in as in the main window. */
export interface DeskAgent {
  agentRef: string;
  name: string;
  provider: ProviderId;
  /** The project whose file it is. */
  projectId: string | null;
  /** The project its file says it works in. */
  homeProject?: string;
  /** The begin of its description. */
  description: string;
  starters: string[];
  title?: string;
  icon?: string;
  color?: string;
  /** What Claude Code calls its colour. */
  claudeColor?: string;
  /** Its file cannot be read. */
  broken?: true;
  /** Its file lets it do everything without asking. */
  fullAccess?: true;
}

export type DeskProvider = Pick<ProviderView, 'id' | 'status' | 'agentReady' | 'signedIn'> & { name: string; version: string | null };

/** What the small chat knows of the app; it never gets the whole state. */
export interface DeskChatState {
  language: Language | null;
  appearance?: Appearance;
  projects: { id: string; name: string }[];
  activeProjectId: string | null;
  agents: DeskAgent[];
  providers: DeskProvider[];
  sendKey?: 'modEnter';
  turnSteps: TurnSteps;
  /** The sentence about the account was not said yet: the first message to Claude goes out from the main window. */
  noticeDue: boolean;
  /** The agents with a place in the dock; null without a dock. */
  pins: string[] | null;
  /** The switches the chat asks about; it does not get the others. */
  features: { voice: boolean; screenPicture: boolean };
  /** The microphone the user chose, with `voiceLanguage` all of `settings.voice` it needs. */
  microphone?: Microphone;
  /** `settings.voice.language`: what the user speaks, when they chose it. */
  voiceLanguage?: SpeechLanguage;
  /** The user turned off what a new chat offers to begin with. */
  firstSteps?: false;
}

/** A chat, an empty chat with an agent, or the list to choose one from. */
export type DeskChatTarget = Extract<NoticeTarget, { kind: 'thread' | 'newChat' }>;

/** The window of the desktop the small chat lies in. */
export type DeskChatHost = 'dock' | 'island';

/** What the small chat is to show, and where. The same five are sent with `desk:chatOpen`. */
export interface DeskChatOpen {
  target: DeskChatTarget;
  at: DeskChatHost;
  pinned: boolean;
  /** The number of this opening: the page says it with everything it says of itself. */
  asked: number;
  /** The key that works in every program opened it: only a field to ask in, until something is asked. */
  quick: boolean;
}

/** What the small chat says of itself; its window closes by a click elsewhere only while nothing holds it. */
export interface DeskChatSays {
  shows: DeskChatTarget | null;
  /** Of which opening that is: what was said of the one before counts no more. */
  asked: number;
  pinned: boolean;
  /** Something typed was not sent, or a message is on its way. */
  busy: boolean;
  /** Only the field stands there and is so high, in CSS pixels; without it the page needs all the room there is. */
  tall?: number;
}

/** How far the user came with the questions of an agent (`QuestionsDraft` of agent/questionDraft.ts). */
export interface DeskAnswers {
  step: number;
  answers: Readonly<Record<string, { picked: readonly string[]; own: string; isOwn: boolean }>>;
}

/** What was typed and not sent. */
export interface DeskUnsent {
  text: string;
  attachments: Attachment[];
  quotes?: string[];
  /** The user sent it: it goes out by itself, once what comes before a first message is asked. */
  goes?: true;
  /** Picked and written answers, by the key of their questions. Never of questions that ask for a secret. */
  answers?: Readonly<Record<string, DeskAnswers>>;
}

type DeskPlace = { threadId: string } | { agentRef: string; projectId: string };

/** What the small chat has no room for, with what was typed in it. */
export type DeskHandover = (
  | { kind: 'thread'; threadId: string }
  | { kind: 'draft'; agentRef: string; projectId: string }
  | { kind: 'file'; threadId: string; path: string }
  | { kind: 'model'; threadId: string }
  /** A link of an answer to a file outside the project: the main window finds the file itself and asks. */
  | { kind: 'link'; threadId: string; address: string }
  /** Signs in, updates or installs the provider. */
  | { kind: 'fix'; fix: 'signIn' | 'update' | 'install'; provider: ProviderId; at: DeskPlace }
  /** The chat on the screen, with its agent unfolded in the list. */
  | { kind: 'chats'; agentRef: string; at: DeskPlace }
  | { kind: 'newAgent' }
  | { kind: 'newGroup' }
  /** Only the window. */
  | { kind: 'main' }
) & { unsent?: DeskUnsent };

/** A display of this computer, with the name the island keeps it by. */
export interface DeskDisplay {
  name: string;
  width: number;
  height: number;
  isMain: boolean;
}

export interface DeskApi {
  /** The displays from the left to the right; none where there is no island. */
  displays(): Promise<DeskDisplay[]>;
  chatState(): Promise<DeskChatState>;
  openAttention(target: AttentionTarget): Promise<void>;
  /** What the small chat was opened with, or showed last. */
  chatTarget(): Promise<DeskChatOpen | null>;
  chatSays(says: DeskChatSays): Promise<void>;
  closeChat(): Promise<void>;
  /** Gives an agent a place in the dock, or takes it. */
  pinAgent(agentRef: string, on: boolean): Promise<void>;
  /** Shows it in the main window. False when that did not take it: what was typed is still only here. */
  openInMain(what: DeskHandover): Promise<boolean>;
  /** The main window fetches what it is to open. */
  takeHandover(): Promise<DeskHandover[]>;
  /** Hides a dock that is on the screen and brings one that is not; `noChats`: it comes with the first chat. */
  toggleDock(): Promise<'shown' | 'hidden' | 'noChats'>;
  /** Whether another program has the key of the quick question. */
  isQuickKeyTaken(): Promise<boolean>;
}

// ---- between Rust and the pages of the dock and the island ----

/** What Rust posts into the page: a whole view and the outline to draw it on, or null to show nothing. */
export interface DeskPost<View> {
  /** `desk:leave`, alone: the window goes out of sight in a moment. */
  event: 'desk:dock' | 'desk:island' | 'desk:leave';
  view: View | null;
  /** The path of the panel in CSS px, the same outline the window is cut to. */
  path: string;
  /** The box of the panel in the page. */
  box: { x: number; y: number; width: number; height: number };
  /** The dock: which part of the window it has; a chat beside it may reach higher and lower. */
  strip?: { top: number; height: number };

  /** `appearance.movingFaces`; absent: they may move. */
  movingFaces?: boolean;
}

/** All a page may say; anything else is dropped (`desk/view.rs`). */
export type DockWord =
  | { what: 'ready' }
  | { what: 'open'; key: string }
  | { what: 'new' }
  | { what: 'terminals' }
  | { what: 'more' }
  | { what: 'menu'; key?: string }
  | { what: 'move'; key: string; to: number }
  | { what: 'hover'; on: boolean }
  | { what: 'drag' }
  | { what: 'hide' }
  /** The box of the name beside the dock, `x, y, width, height` in the page; none: it is gone. */
  | { what: 'tip'; box?: [number, number, number, number] };

export type IslandWord =
  | { what: 'ready' }
  /** The view is on the screen: from now on its buttons count. */
  | { what: 'drawn'; v: number }
  | { what: 'click'; ticket: string; n: number }
  | { what: 'open'; row?: number }
  /** The size the content needs. */
  | { what: 'size'; v: number; width: number; height: number }
  | { what: 'menu' }
  /** The agent of this row stops. */
  | { what: 'halt'; row: number }
  /** The control of a program ends. */
  | { what: 'stop' }
  /** `moved`: since the last view came, so it does not only lie where the view appeared. */
  | { what: 'hover'; on: boolean; moved?: true };
