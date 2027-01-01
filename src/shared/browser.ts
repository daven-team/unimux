/**
 * The browser beside a chat (1.3.1, unimux-app src/browser): what the panel shows of it and may ask for. An agent uses it through
 * the tool `browser`, the user through the panel, and one of them has the page at a time (`BrowserHolder`). Windows only.
 */

/** Who has the page: `asked`: the agent asked the user to take it. */
export type BrowserHolder = 'nobody' | 'agent' | 'user' | 'asked';

/** What the user is asked to do on the page themselves. */
export type BrowserReason = 'signIn' | 'code' | 'payment' | 'captcha' | 'other';

export interface BrowserTab {
  id: number;
  url: string;
  title: string;
  isLoading: boolean;
  isSecure: boolean;
  /** `tookTooMuch`: ended because it filled the memory of the app. */
  hasFailed?: 'crashed' | 'blocked' | 'offline' | 'tookTooMuch';
}

/** One step of an agent. It is at the start of what the tool answered too (mcp_app/browser.rs), so it is there also when the rest was cut. */
export interface BrowserStep {
  kind: 'opened' | 'looked' | 'pictured' | 'pressed' | 'typed' | 'keyed' | 'chosen' | 'scrolled' | 'waited' | 'moved' | 'uploaded' | 'handedOver' | 'closed' | 'listed';
  /** The domain, as `example.com`. */
  site?: string;
  /** The name of what was pressed or written in. */
  element?: string;
  /** What was typed or chosen, without what looks like a key. */
  text?: string;
  /** It was sent, and nobody knows whether it happened. */
  isUnsure?: boolean;
}

/** One from the log. */
export interface LoggedBrowserStep extends BrowserStep {
  at: number;
  /** The address without its query and fragment. */
  url?: string;
  /** Why it did not happen, in the words the agent got. */
  failure?: string;
  /** A `data:` address. */
  picture?: string;
}

export interface BrowserView {
  threadId: string;
  tabs: BrowserTab[];
  /** The `id` of the tab in front; 0: there is none. */
  current: number;
  holder: BrowserHolder;
  /** What the agent does right now, or did last in this turn. */
  step?: BrowserStep;
  /** Only with the holder `asked`. */
  asked?: BrowserReason;
  canGoBack: boolean;
  canGoForward: boolean;
  /** The user stopped it: the agent has nothing until they write again. */
  isStopped: boolean;
  /** The user has the page, and it may have something in it that the agent typed. `refused`: it wanted to send something before the user did anything there. */
  typed?: 'there' | 'refused';
}

export interface BrowserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the page lies in the window, in CSS pixels; `rect: null`: nowhere. */
export interface BrowserPlace {
  threadId: string;
  rect: BrowserRect | null;
  /** Pixels of the screen per CSS pixel. */
  scale: number;
  radius: number;
  /** What of the window lies over the page, in the coordinates of `rect`. */
  holes: BrowserRect[];
}

/** A press of a key in the page: the number of the key in Windows. */
export interface BrowserKeys {
  key: number;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

export interface BrowserApi {
  /** `null`: this chat has no browser open, or this version has none. */
  view(threadId: string): Promise<BrowserView | null>;
  /** An address of the user, as they wrote it. */
  open(threadId: string, address: string, newTab?: boolean): Promise<BrowserView>;
  go(threadId: string, to: 'back' | 'forward' | 'reload' | 'stop'): Promise<void>;
  tab(threadId: string, id: number, what: 'show' | 'close'): Promise<void>;
  /** At most one per frame. */
  place(place: BrowserPlace): void;
  /** The keyboard goes into the page. */
  focus(threadId: string): void;
  /** The keys that the page does not get: `browser:shortcut` tells of them. */
  shortcuts(keys: BrowserKeys[]): void;
  /** The page as a picture, for the time something covers it. */
  still(threadId: string): Promise<{ jpeg: Uint8Array } | null>;
  take(threadId: string): Promise<void>;
  giveBack(threadId: string): Promise<void>;
  stop(threadId: string): Promise<void>;
  close(threadId: string): Promise<void>;
  /** The steps of the agents in this chat, the oldest first. */
  steps(threadId: string): Promise<LoggedBrowserStep[]>;
  /** Every sign-in, every file of a page and the log go. */
  clear(): Promise<void>;
}

/** Off when nobody chose. It is about the agents: the user has the panel without it. */
export const browserAllowed = (settings: { agentBrowser?: boolean }): boolean => settings.agentBrowser === true;
