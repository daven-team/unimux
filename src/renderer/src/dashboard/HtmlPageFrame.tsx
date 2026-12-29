// An HTML page of the Dashboard in a frame of its own origin (the `unimux-page` scheme). An agent wrote it, so it is a picture
// until the user runs it, and then it runs without a network, without storage and without a way to the app: the frame gets
// the colours of the theme and nothing it says is ever read.
import { useEffect, useRef, useState } from 'react';
import type { Page } from '../../../shared/dashboard';
import { useI18n } from '../i18n';
import { currentTheme, onThemeChange } from '../theme/theme';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';

/** The theme variables a running page gets. */
const THEME_VARS = [
  '--surface-page', '--surface-card', '--border-subtle', '--text-primary', '--text-secondary', '--text-muted', '--accent',
  '--status-ok', '--status-warning', '--status-danger',
  '--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5', '--chart-6', '--chart-7', '--chart-8',
  '--font-ui', '--font-mono', '--radius-sm', '--radius-lg',
] as const;

/** The sandbox of the frame: never `allow-same-origin`, which would give the page the storage of its scheme. */
export function pageFrameSandbox(run: boolean): '' | 'allow-scripts' {
  return run ? 'allow-scripts' : '';
}

function sendTheme(frame: HTMLIFrameElement): void {
  const style = getComputedStyle(document.documentElement);
  const vars: Record<string, string> = Object.fromEntries(THEME_VARS.map((name) => [name, style.getPropertyValue(name).trim()]));
  // A page sets what it gets on its root: with the scheme its fields, scroll bars and unstyled text fit the colours too.
  vars['color-scheme'] = currentTheme();
  // A sandboxed page has no origin to name here.
  frame.contentWindow?.postMessage({ type: 'unimux-theme', vars }, '*');
}

interface FrameViewProps {
  /** The address of the page; null while it is on its way. */
  url: string | null;
  run: boolean;
  title?: string;
  onRun(): void;
  onStop(): void;
}

/** The bar with the state of the page, and the frame. */
export function HtmlPageFrameView({ url, run, title, onRun, onStop }: FrameViewProps) {
  const { tr } = useI18n();
  const frame = useRef<HTMLIFrameElement>(null);
  // A running page keeps what it was told on load: another theme is told again.
  useEffect(() => (run ? onThemeChange(() => { if (frame.current) sendTheme(frame.current); }) : undefined), [run]);
  return (
    <div className="dash-html">
      <div className="dash-html-bar">
        <span className="dash-html-state" role="status">
          {run ? tr('Strona działa w piaskownicy bez dostępu do unimux.') : tr('Ta strona jest statyczna. Skrypty są wyłączone.')}
        </span>
        <Button size="sm" testId={run ? 'dashboard-page-stop' : 'dashboard-page-run'} onClick={run ? onStop : onRun}>
          {run ? tr('Zatrzymaj') : tr('Uruchom stronę')}
        </Button>
      </div>
      {/* The key: a sandbox counts for the next document only, so another address is another frame. */}
      {url ? (
        <iframe
          key={url}
          ref={frame}
          className="dash-html-frame"
          title={title}
          sandbox={pageFrameSandbox(run)}
          referrerPolicy="no-referrer"
          src={url}
          data-testid="dashboard-page-frame"
          onLoad={run ? (e) => sendTheme(e.currentTarget) : undefined}
        />
      ) : null}
    </div>
  );
}

function PageFrame({ page }: { page: Page }) {
  const { tr } = useI18n();
  /** What the user asked for; a new object asks for the address again. */
  const [asked, setAsked] = useState({ run: false });
  const [answer, setAnswer] = useState<{ to: object; url: string | null; failed?: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    window.mc.dashboard.pageUrl(page.id, asked.run).then(
      (url) => { if (live) setAnswer({ to: asked, url }); },
      () => { if (live) setAnswer({ to: asked, url: null, failed: true }); },
    );
    return () => { live = false; };
  }, [page.id, asked]);
  // The answer to an earlier question never stays on screen: Stop ends the page at once.
  const current = answer?.to === asked ? answer : null;
  if (current?.failed) {
    return (
      <Callout tone="warning" actions={<Button size="sm" testId="dashboard-page-retry" onClick={() => setAsked({ run: false })}>{tr('Spróbuj ponownie')}</Button>}>
        {tr('Nie udało się wczytać tego widoku.')}
      </Callout>
    );
  }
  if (current && !current.url) return <Callout tone="info">{tr('Ta wersja unimux nie pokazuje stron HTML.')}</Callout>;
  return <HtmlPageFrameView url={current?.url ?? null} run={asked.run} title={page.title} onRun={() => setAsked({ run: true })} onStop={() => setAsked({ run: false })} />;
}

/** The page, static until the user runs it; a new revision is static again. */
export function HtmlPageFrame({ page }: { page: Page }) {
  return <PageFrame key={`${page.id}/${page.rev}`} page={page} />;
}
