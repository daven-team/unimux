import { lazy, Suspense, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { DetachedApp } from './components/DetachedApp';
import { detachedId } from './windowRole';
import { ErrorBoundary, WindowFallback } from './components/ErrorBoundary';
import { TooltipHost } from './ui/Tooltip';
import { ConfirmHost } from './ui/ConfirmDialog';
import { ToastHost, toastRows, subscribeToasts } from './ui/Toast';
import { CaptionButtons } from './components/CaptionButtons';
import { installErrorReporting } from './errorReport';
import { watchLongTasks } from './longTasks';
import './agent/chatPort';
import './agent/chatBoot';
import './theme/fonts.css';
import './theme/tokens.css';
import './styles.css';
import './components/statusStyles.css';
import { watchSpinners } from '../../shared/spinSync';
import { onWindowShown } from './windowShown';
import { initUiZoom } from './uiZoom';
import { flowThemes } from './theme/flow';
import { loadFeatures } from './features';
import { galleryRequested } from './ui/gallery/galleryGate';

installErrorReporting();
watchLongTasks();
initUiZoom();
flowThemes();
watchSpinners(document, requestAnimationFrame, onWindowShown);
// The last resort: a render error no inner boundary caught leaves a "reload the window" card, not a blank window.
// The tooltip host sits beside the app: titles get the styled bubble on the boot and language screens and the fallback too.
// So does the confirm host (1.3.0): the confirms useConfirm asks for show in every window, over whatever screen is up.
// And the toast host (1.3.0): toasts show in every window (the detached ones too) and over the boot and language screens.
// So do the caption buttons of the Tauri build on Windows (W1): every screen of every window has them, like 1.1.4's overlay.
// A detached window (1.0.6, `?detached=<id>`) shows one tab with its own title bar instead of the whole app.
// The development feature switches (1.3.0) are read before the first render, so feature UI never flips after it appeared;
// loadFeatures never rejects (the defaults stay when the app does not answer).
// The component gallery (1.3.0) replaces the app only in a check build opened with `?gallery=1`; the env test comes first so a
// release build (no VITE_MC_GALLERY) folds it to false and drops the gallery chunk.
const galleryOn = import.meta.env.VITE_MC_GALLERY === '1' && galleryRequested(import.meta.env.VITE_MC_GALLERY, window.location.search);
const LazyGallery = galleryOn ? lazy(() => import('./ui/gallery/Gallery')) : null;
const GalleryRoot: ComponentType | null = LazyGallery && (() => <Suspense fallback={null}><LazyGallery /></Suspense>);
const Root = detachedId !== null ? DetachedApp : GalleryRoot ?? App;
void loadFeatures().then(() => {
  createRoot(document.getElementById('root')!).render(<><ErrorBoundary name="window" fallback={() => <WindowFallback />}><Root /></ErrorBoundary><TooltipHost /><ConfirmHost /><ToastHost /><CaptionButtons /></>);
});

// Handle for automated smoke tests driven over the DevTools protocol.
import * as actions from './actions';
import { useStore } from './store';
import { terminals } from './terminals/TerminalManager';
import { useSftpStore } from './sftpStore';
import { useFileStore } from './files';
import * as files from './files';
import * as detach from './detach';
import * as dbTabs from './db/tabs';
import * as dbClient from './db/dbClient';
import * as redis from './redis/redisClient';
import * as mcpDialogs from './mcpDialogs';
import { setProviderLimits } from './shell/extraLimits';
// `toasts`: the toasts on screen and their changes (a repeat of a shown toast is no new element, so scripts that count asks watch this).
const toasts = { rows: toastRows, subscribe: subscribeToasts };
(window as unknown as { __mc: unknown }).__mc = { actions, useStore, terminals, useSftpStore, useFileStore, files, detach, dbTabs, dbClient, redis, toasts, setProviderLimits, mcpDialogs };

// A file dropped anywhere the app does not handle must never make the window navigate to it.
for (const type of ['dragover', 'drop'] as const) {
  window.addEventListener(type, (e) => { if (!e.defaultPrevented && e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
}
