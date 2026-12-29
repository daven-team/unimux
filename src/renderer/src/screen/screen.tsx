/** The page over a frozen screen, where the user cuts and marks the picture. It asks for the picture, draws it and gives the
 *  finished one back (`window.mc.screen`); the window goes with it. Its language comes with its address: the page knows neither the
 *  state nor the settings. */
import { createRoot } from 'react-dom/client';
import { isLanguage } from '../../../shared/languages';
import { installErrorReporting, reportError } from '../errorReport';
import { loadLanguageTable } from '../messageTable';
import '../theme/fonts.css';
import '../theme/tokens.css';
import { fontOf } from './marks';
import { ScreenPage } from './ScreenPage';

installErrorReporting();

/** The next picture of a window that is shown; a hidden one may get none. */
const drawn = (): Promise<unknown> => Promise.race([
  new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }),
  new Promise((resolve) => { setTimeout(resolve, 150); }),
]);

async function start(): Promise<void> {
  const language = new URLSearchParams(location.search).get('language');
  const [image] = await Promise.all([
    window.mc.screen.image(),
    isLanguage(language) ? loadLanguageTable(language).then(() => { document.documentElement.lang = language; }, () => undefined) : undefined,
    // A canvas does not wait for its font, and the letters beyond the English ones are in a file of their own.
    document.fonts.load(fontOf(1), 'Aą').catch(() => undefined),
  ]);
  const onDrawn = (): void => { void drawn().then(() => window.mc.screen.ready()); };
  createRoot(document.getElementById('root')!).render(<ScreenPage image={image} onDrawn={onDrawn} />);
}

start().catch((error: unknown) => {
  reportError('screen-picture', error);
  // Nobody sees this window yet: nothing waits for it.
  void window.mc.screen.done(new Uint8Array()).catch(() => undefined);
});
