import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { compareVersions } from '../../../shared/changelog';
import type { UpdateState } from '../../../shared/types';
import { useHoldBusy } from '../ui/Spinner';

/** A check is often over at once: the user should see that there was one. */
export const CHECK_SHOWN_MS = 800;
const ANSWER_SHOWN_MS = 6000;

/** No newer version is known. `current` alone does not say so: it also comes for a newer version whose installation failed a short while ago. */
export function isUpToDate({ status, version = '' }: UpdateState, currentVersion: string): boolean {
  return status === 'current' && compareVersions(version, currentVersion) <= 0;
}

/** What the chip in the title bar tells a screen reader now: a new object for each time it says something, `null` while it is silent. */
export const useChipNews = create<{ news: object | null }>(() => ({ news: null }));

/** Ends with the look for updates. A failed call shows as the state of the update too. */
export function requestUpdateCheck(): Promise<void> {
  return window.mc.checkUpdates().catch((error) => {
    window.dispatchEvent(new CustomEvent('update:renderer-error', { detail: String(error) }));
  });
}

const LOOK = 'update:look';
/** The app menu asks for a look: the bar at the bottom, which has the version, makes it and answers. */
export const askUpdateLook = (): void => { window.dispatchEvent(new Event(LOOK)); };
export function useUpdateAsked(look: () => void): void {
  const latest = useRef(look);
  latest.current = look;
  useEffect(() => {
    const onAsked = (): void => latest.current();
    window.addEventListener(LOOK, onAsked);
    return () => window.removeEventListener(LOOK, onAsked);
  }, []);
}

/** Live updater state plus the running version; shared by every place that shows update status. */
export function useUpdateState(): { update: UpdateState; currentVersion: string } {
  const [update, setUpdate] = useState<UpdateState>({ status: 'idle' });
  const [currentVersion, setCurrentVersion] = useState('');
  useEffect(() => {
    let mounted = true;
    let receivedEvent = false;
    const unsubscribe = window.mc.on('update:state', (next) => { receivedEvent = true; if (mounted) setUpdate(next); });
    const failed = (event: Event) => { receivedEvent = true; setUpdate({ status: 'error', message: (event as CustomEvent<string>).detail }); };
    window.addEventListener('update:renderer-error', failed);
    void window.mc.getUpdate().then((next) => {
      if (!mounted) return;
      setCurrentVersion(next.currentVersion);
      if (!receivedEvent) setUpdate(next);
    }).catch((error) => { if (mounted && !receivedEvent) setUpdate({ status: 'error', message: String(error) }); });
    return () => { mounted = false; unsubscribe(); window.removeEventListener('update:renderer-error', failed); };
  }, []);
  return { update, currentVersion };
}

/**
 * A look for updates that the user started in this place. `isAnswered`: it ended a moment ago, so the answer shows.
 * `isTold`: the chip told a screen reader what the look found, so this place does not say it again.
 */
export function useUpdateLook(): { isBusy: boolean; isAnswered: boolean; isTold: boolean; look(): Promise<void> } {
  const [isAsking, setAsking] = useState(false);
  const [isAnswered, setAnswered] = useState(false);
  const [newsBefore, setNewsBefore] = useState<object | null>(null);
  const news = useChipNews((st) => st.news);
  const isBusy = useHoldBusy(isAsking, CHECK_SHOWN_MS);
  const isShown = isAnswered && !isBusy;
  // Not the status `checking`: with an update on offer already, a look changes nothing in the state.
  const look = async (): Promise<void> => {
    setNewsBefore(useChipNews.getState().news);
    setAnswered(false);
    setAsking(true);
    await requestUpdateCheck();
    setAsking(false);
    setAnswered(true);
  };
  useEffect(() => {
    if (!isShown) return undefined;
    const timer = setTimeout(() => setAnswered(false), ANSWER_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [isShown]);
  return { isBusy, isAnswered: isShown, isTold: news !== null && news !== newsBefore, look };
}
