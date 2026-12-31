// What the app knows of the browsers beside the chats, by thread. In the main bundle and small: the strip and the list of chats show
// that an agent has one. The panel itself (BrowserPanel.tsx) comes when its tab is opened.
import { useEffect } from 'react';
import { create } from 'zustand';
import type { BrowserView } from '../../../shared/browser';
import { useFeature } from '../features';
import { frameNow, hasRoomBeside, isRightTaken, isTabShown, openForAgent, openRight, useRightPanel } from '../shell/rightPanelStore';

interface BrowserStore {
  views: Readonly<Record<string, BrowserView>>;
  /** Counts the clicks on a page that the agent has, by thread: its "Przejmij" flashes. */
  flashes: Readonly<Record<string, number>>;
}

export const useBrowsers = create<BrowserStore>(() => ({ views: {}, flashes: {} }));

const isUsed = (view: BrowserView | undefined): boolean => view !== undefined && (view.holder === 'agent' || view.holder === 'asked');

/** The chats whose panel came up by itself in the turn that runs: closed by the user, it stays closed. */
const shownFor = new Set<string>();

export function noteBrowser(view: BrowserView): void {
  const isEmpty = view.tabs.length === 0 && view.holder === 'nobody' && !view.isStopped;
  useBrowsers.setState(({ views }) => {
    const { [view.threadId]: _before, ...others } = views;
    return { views: isEmpty ? others : { ...others, [view.threadId]: view } };
  });
  if (!isUsed(view)) { if (view.holder === 'nobody') shownFor.delete(view.threadId); return; }
  if (view.tabs.length > 0 && !shownFor.has(view.threadId)) showBeside(view.threadId);
}

/** The agent opened a page: it shows beside the chat in front, unless the user is busy in the panel or the panel would lie over the chat. */
function showBeside(threadId: string): void {
  const frame = frameNow();
  if (useRightPanel.getState().chatId !== threadId || frame.surface !== 'agent' || frame.page !== null) return;
  shownFor.add(threadId);
  if (isTabShown(frame, 'browser') || isRightTaken() || !hasRoomBeside()) return;
  openForAgent(() => openRight('browser'));
}

/** The page of an agent takes no click: it goes through to the place below (PagePlace.tsx), which tells here. */
export const flashBrowser = (threadId: string): void => useBrowsers.setState(({ flashes }) => ({ flashes: { ...flashes, [threadId]: (flashes[threadId] ?? 0) + 1 } }));

export const useBrowserView = (threadId: string): BrowserView | undefined => useBrowsers((st) => st.views[threadId]);

/** Whether an agent has the browser of one of these chats, or asks the user to take it. */
export const useBrowserInUse = (threadIds: readonly string[]): boolean => useBrowsers((st) => threadIds.some((id) => isUsed(st.views[id])));

/** Follows the browsers for as long as Agent mode is there. */
export function useBrowserFeed(): void {
  const isOn = useFeature('agentBrowser');
  useEffect(() => {
    if (!isOn) return;
    return window.mc.on('browser:changed', noteBrowser);
  }, [isOn]);
}
