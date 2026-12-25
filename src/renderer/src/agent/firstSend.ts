/** What stands between a message and the agent: the sign-in, the trust in the folder, one sentence about the account. */
import { create } from 'zustand';
import type { ChatResult, FolderPlace, UntrustedFolder } from '../../../shared/chat';
import { providerSignInMethods, type ProviderId } from '../../../shared/providers';
import { updateSettings } from '../../../shared/state';
import { openProviderSignIn } from '../providers/signIn';
import { getS, getUi, setUi, update, useStore } from '../store';
import type { ChatFailure } from './chatErrors';
import { changeContent } from './composerContent';
import { useTrustQuestion } from './folderTrust';
import { claudeUsesApiKey, isNoticeDue } from './headerLogic';
import { providerView, withSignIns } from './providerReady';

export type FirstStep = 'signIn' | 'folder' | 'notice';

export interface FirstSendState {
  /** `null`: nobody knows. */
  signedIn: boolean | null | undefined;
  /** The folder the user has to trust first. */
  folder: UntrustedFolder | null;
  /** The sentence about the account was never shown. */
  isNoticeDue: boolean;
}

/** What is left to do before a message can go out, always in this order; the folder and the sentence are one card. */
export function firstSendSteps({ signedIn, folder, isNoticeDue: hasNotice }: FirstSendState): FirstStep[] {
  return [
    ...(signedIn === false ? ['signIn' as const] : []),
    ...(folder ? ['folder' as const] : []),
    ...(hasNotice ? ['notice' as const] : []),
  ];
}

export interface FirstSendCard {
  folder: UntrustedFolder | null;
  hasNotice: boolean;
  answer: (isYes: boolean) => void;
  answered: Promise<boolean>;
}

/** The cards that wait for an answer, by the key of the composer whose message waits with them. */
export const useFirstSendCards = create<Readonly<Record<string, FirstSendCard | undefined>>>(() => ({}));

const NOT_NOW = { ok: false, code: 'refused', message: 'not now' } as const;
/** The user went back to writing: that is no failure. */
export const isNotNow = ({ code, message }: ChatFailure): boolean => code === NOT_NOW.code && message === NOT_NOW.message;

function ask(key: string, folder: UntrustedFolder | null, hasNotice: boolean): Promise<boolean> {
  const open = useFirstSendCards.getState()[key];
  // Another message of this composer waits: one answer holds for both, and a card that asks for something else comes after it.
  if (open) {
    const isSame = (folder === null || folder.path === open.folder?.path) && (open.hasNotice || !hasNotice);
    return open.answered.then((isYes) => isYes && (isSame || ask(key, folder, hasNotice)));
  }
  let resolve: (isYes: boolean) => void;
  const answered = new Promise<boolean>((done) => { resolve = done; });
  const answer = (isYes: boolean): void => {
    useFirstSendCards.setState({ [key]: undefined });
    resolve(isYes);
  };
  useFirstSendCards.setState({ [key]: { folder, hasNotice, answer, answered } });
  return answered;
}

/** Asked anew: the list of the window may be older than a sign-in in a terminal. */
async function isSignedOut(provider: ProviderId): Promise<boolean> {
  try {
    return withSignIns(await window.mc.providers.list()).find((view) => view.id === provider)?.signedIn === false;
  } catch {
    return false;
  }
}

const isSigningIn = (): boolean => {
  const { modal, install } = getUi();
  return install !== null || modal?.kind === 'auth' || modal?.kind === 'providerSignIn';
};

/** Resolves when the windows of the sign-in are closed; it may go through the install of the program and back. */
function whenSignInIsOver(): Promise<void> {
  return new Promise((resolve) => {
    let timer: number | undefined;
    const check = (): void => {
      window.clearTimeout(timer);
      // One window closes a moment before the next one opens.
      if (!isSigningIn()) timer = window.setTimeout(() => { off(); resolve(); });
    };
    const off = useStore.subscribe(check);
    check();
  });
}

/** Opens the sign-in of `provider` and tells whether the user is signed in after it. */
export async function signInFirst(provider: ProviderId): Promise<boolean> {
  if (provider === 'claude' || provider === 'codex') setUi({ modal: { kind: 'auth', provider, target: { type: 'main' } } });
  else if (providerSignInMethods(provider, getS().settings.customProviders).length > 0) openProviderSignIn(provider);
  else return true;
  await whenSignInIsOver();
  return !await isSignedOut(provider);
}

const isNoticeOpen = (provider: ProviderId, usesApiKey: boolean): boolean => isNoticeDue({ seen: getS().settings.agentModeNoticeSeen, provider, usesApiKey });

/** Whether the account of the user pays, and not a key of theirs. */
async function usesAccount(provider: ProviderId): Promise<boolean> {
  const names = await Promise.resolve().then(() => window.mc.providers.secretNames(provider)).catch((): string[] => []);
  return isNoticeOpen(provider, claudeUsesApiKey(names, getS().settings.providers?.claude?.env));
}

async function folderToTrust(place: FolderPlace): Promise<UntrustedFolder | null> {
  // Without an answer the start itself refuses and names the folder.
  return Promise.resolve().then(() => window.mc.chat.folderToTrust(place)).then((folder) => folder ?? null, () => null);
}

export interface FirstSend {
  /** The key of the composer (`composerContent.ts`). */
  key: string;
  provider: ProviderId;
  place: FolderPlace;
}

/**
 * Sends a message of the user with `call`, after what has to come first; it goes out by itself then, and once. `isNotNow` tells
 * a user who went back to writing from a refusal.
 */
export async function withFirstSteps<T>({ key, provider, place }: FirstSend, call: () => Promise<ChatResult<T>>): Promise<ChatResult<T>> {
  let isHeld = false;
  // From the first look on the message is only in this window, and a second one would overtake it.
  const hold = (isOpen: boolean): void => {
    if (isOpen === isHeld) return;
    isHeld = isOpen;
    // A draft is locked already: its message begins a thread.
    if ('threadId' in place) changeContent(key, { starting: isOpen });
    useTrustQuestion.setState({ isOpen });
  };
  try {
    const seemsSignedOut = providerView(provider)?.signedIn === false;
    hold(seemsSignedOut || isNoticeOpen(provider, false));
    if (seemsSignedOut && await isSignedOut(provider) && !await signInFirst(provider)) return NOT_NOW;
    let hasNotice = isNoticeOpen(provider, false) && await usesAccount(provider);
    let folder = hasNotice ? await folderToTrust(place) : null;
    let trusted: string | null = null;
    for (;;) {
      if (firstSendSteps({ signedIn: true, folder, isNoticeDue: hasNotice }).length > 0) {
        hold(true);
        if (!await ask(key, folder, hasNotice)) return NOT_NOW;
        if (hasNotice) update((st) => updateSettings(st, { agentModeNoticeSeen: true }));
        hasNotice = false;
        if (folder) {
          trusted = folder.path;
          const saved = await window.mc.chat.trustFolder(folder.path);
          if (!saved.ok) return saved;
        }
      }
      hold(false);
      const result = await call();
      // The same folder again: the yes did not help, and one more would not either.
      if (result.ok || !result.folder || result.folder.path === trusted) return result;
      folder = result.folder;
    }
  } finally {
    hold(false);
  }
}
