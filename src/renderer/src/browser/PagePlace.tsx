// The place of the page in the panel. The page itself is painted over the window by the system (unimux-app src/browser); here is
// only an empty box that says where, and the still picture that stands in for it (pageFollower.ts decides when).
import { useEffect, useRef } from 'react';
import { pageShortcuts, pressOf } from '../../../shared/browserKeys';
import { featureFlags } from '../features';
import { subscribeFrame } from '../shell/rightPanelStore';
import { currentShortcuts } from '../shortcuts';
import { useStore } from '../store';
import { floatingOver, floatingRoots, watchFloating } from '../ui/floating';
import { closeFloating, focusableIn } from '../ui/layers';
import { PageFollower, type Seen } from './pageFollower';

interface Still { url: string; width: number }

/** The still picture of a thread, ready to be painted. */
async function takeStill(threadId: string): Promise<Still | null> {
  const still = await window.mc.browser.still(threadId);
  if (!still) return null;
  const url = URL.createObjectURL(new Blob([still.jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }));
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    return { url, width: image.naturalWidth };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

/** What moves together with the frame of the app, and not inside a chat or a list. */
const mayMove = (target: EventTarget | null, place: Element): boolean => target instanceof Element && (target.contains(place) || !target.closest('.app-body'));

/** Keeps the page of `threadId` over `place`, and its picture in `picture`. */
function followPlace(threadId: string, place: HTMLElement, picture: HTMLImageElement): () => void {
  let isDragged = false;
  let shown: Still | null = null;
  const look = (): Seen | null => {
    if (!place.isConnected) return null;
    const box = place.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return null;
    const { boxes, isCovered } = floatingOver(box, floatingRoots(place));
    return {
      box, scale: window.devicePixelRatio || 1, radius: parseFloat(getComputedStyle(place).borderTopLeftRadius) || 0,
      over: boxes, isCovered, isHeld: isDragged || document.documentElement.classList.contains('panel-resizing'),
    };
  };
  const follower = new PageFollower<Still>({
    look,
    place: (at) => window.mc.browser.place({ threadId, ...at }),
    still: () => takeStill(threadId),
    show: (still) => {
      if (shown && shown !== still) URL.revokeObjectURL(shown.url);
      shown = still;
      picture.hidden = still === null;
      // As large as it was: a place that grows shows more of nothing, never a stretched page.
      if (still) { picture.src = still.url; picture.style.width = `${still.width / (window.devicePixelRatio || 1)}px`; } else picture.removeAttribute('src');
    },
    frame: (run) => { const id = requestAnimationFrame(run); return () => cancelAnimationFrame(id); },
    later: (run, ms) => { const id = window.setTimeout(run, ms); return () => window.clearTimeout(id); },
    now: () => performance.now(),
  });
  const poke = (): void => follower.poke();
  const drag = (isOn: boolean) => () => { if (isDragged !== isOn) { isDragged = isOn; poke(); } };
  const [start, end] = [drag(true), drag(false)];
  const onDragLeave = (e: DragEvent): void => { if (e.relatedTarget === null) end(); };
  const onMotion = (e: Event): void => { if (mayMove(e.target, place)) poke(); };
  // The page took the keyboard: what was open over the app closes as after a click beside it.
  const onBlur = (): void => { if (document.activeElement === place) closeFloating(); };

  const sized = new ResizeObserver(poke);
  sized.observe(place);
  const held = new MutationObserver(poke);
  held.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  const offs = [subscribeFrame(poke), watchFloating(place, poke)];
  const listeners: [string, EventListener][] = [
    ['resize', poke], ['blur', onBlur], ['dragstart', start], ['dragenter', start], ['dragend', end], ['drop', end], ['dragleave', onDragLeave as EventListener],
    // Nobody moves a free pointer while something is dragged: an end that was never told of.
    ['pointermove', end], ['transitionrun', onMotion], ['transitionend', onMotion], ['animationstart', onMotion], ['animationend', onMotion],
  ];
  for (const [name, listener] of listeners) window.addEventListener(name, listener, true);
  poke();
  return () => {
    for (const [name, listener] of listeners) window.removeEventListener(name, listener, true);
    for (const off of offs) off();
    sized.disconnect();
    held.disconnect();
    follower.stop();
  };
}

/** Where the focus goes when it leaves the page with Tab. */
function besides(place: HTMLElement, isBack: boolean): HTMLElement | null {
  const all = focusableIn(document.body).filter((el) => el === place || (el.checkVisibility?.({ visibilityProperty: true }) ?? true));
  const at = all.indexOf(place);
  return at < 0 ? null : all[isBack ? at - 1 : at + 1] ?? all[isBack ? all.length - 1 : 0] ?? null;
}

/** The window has the keyboard again: so long the word that the page let it go may be on its way. */
const WORD_MS = 120;

export interface PagePlaceProps {
  threadId: string;
  label: string;
  /** The agent has the page: no key and no click goes there. */
  isLocked: boolean;
  /** A click came where the page is, and the agent has it. */
  onLockedClick: () => void;
}

export function PagePlace({ threadId, label, isLocked, onLockedClick }: PagePlaceProps) {
  const place = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  /** When the page last let the keyboard go, and what waits to give it back. */
  const keyboard = useRef({ letGo: -Infinity, isWindowBack: false, timer: 0 });
  useEffect(() => {
    const { current } = keyboard;
    // The window tells it first, and then the element that had the focus.
    const onFocus = (e: FocusEvent): void => {
      if (e.target !== window) return;
      current.isWindowBack = true;
      window.setTimeout(() => { current.isWindowBack = false; });
    };
    window.addEventListener('focus', onFocus, true);
    return () => { window.removeEventListener('focus', onFocus, true); window.clearTimeout(current.timer); };
  }, []);
  /** Gives the page the keyboard, but not when it has just let it go: then only the window came back, and this element with it. */
  const giveKeyboard = (): void => {
    const { current } = keyboard;
    window.clearTimeout(current.timer);
    if (!current.isWindowBack) { window.mc.browser.focus(threadId); return; }
    const at = performance.now();
    current.timer = window.setTimeout(() => {
      if (current.letGo < at - WORD_MS && document.hasFocus() && document.activeElement === place.current) window.mc.browser.focus(threadId);
    }, WORD_MS);
  };
  useEffect(() => followPlace(threadId, place.current!, picture.current!), [threadId]);
  useEffect(() => window.mc.on('browser:focusOut', (from, isBack) => {
    if (from !== threadId || !place.current) return;
    keyboard.current.letGo = performance.now();
    besides(place.current, isBack)?.focus();
  }), [threadId]);
  const overrides = useStore((st) => st.s.settings.shortcuts);
  useEffect(() => { window.mc.browser.shortcuts(pageShortcuts(currentShortcuts(), featureFlags())); }, [overrides]);
  useEffect(() => window.mc.on('browser:shortcut', (from, keys) => {
    if (from !== threadId || !place.current) return;
    keyboard.current.letGo = performance.now();
    const press = pressOf(keys);
    place.current.dispatchEvent(new KeyboardEvent('keydown', press));
    // The page heard the keys go up, or nobody did: what lasts while one is held ends here.
    for (const code of [press.code, 'ControlLeft', 'AltLeft', 'ShiftLeft']) place.current.dispatchEvent(new KeyboardEvent('keyup', { code, key: code?.replace('Left', ''), bubbles: true }));
  }), [threadId]);
  return (
    <div className="browser-page" data-locked={isLocked || undefined}>
      <div ref={place} className="browser-page__place" data-testid="browser-page" role="group" aria-label={label} tabIndex={isLocked ? -1 : 0}
        onFocus={() => { if (!isLocked) giveKeyboard(); }}
        onPointerDown={isLocked ? (e) => { e.preventDefault(); onLockedClick(); } : undefined}>
        <img ref={picture} className="browser-page__still" data-testid="browser-still" alt="" hidden />
      </div>
    </div>
  );
}
