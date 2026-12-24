// One page of the Dashboard: who wrote it and when, and its content. Its links and pictures open in the browser after a
// question, like the links of a terminal; nothing on a page leads this window away.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Page } from '../../../shared/dashboard';
import { formatAgo } from '../../../shared/i18n';
import { copyMarkdownCode, externalMarkdownUrl, scrollToMarkdownAnchor } from '../components/MarkdownPreview';
import { ProviderIcon } from '../components/ProviderIcons';
import { useI18n } from '../i18n';
import { useStore } from '../store';
import { confirmTerminalLink } from '../terminalLinks';
import { ChartBlock } from '../ui/charts';
import { useConfirm } from '../ui/ConfirmDialog';
import { IconButton } from '../ui/IconButton';
import { userChange } from './dashboardStore';
import { HtmlPageFrame } from './HtmlPageFrame';
import { cardOwner, useOwnerNames, useOwnerThreads } from './owners';
import { renderPageMarkdown } from './pageMarkdown';

/** How often the age of the page is counted again. */
const CLOCK_MS = 60_000;

function onPageClick(e: MouseEvent<HTMLElement>): void {
  if (e.button !== 0 && e.button !== 1) return;
  const target = e.target as Element;
  const copy = target.closest('.md-code-copy');
  if (copy) {
    if (e.button === 0) copyMarkdownCode(copy);
    return;
  }
  const link = target.closest('a');
  if (!link) return;
  e.preventDefault();
  const href = link.getAttribute('href') ?? '';
  if (href.startsWith('#')) { scrollToMarkdownAnchor(e.currentTarget, href); return; }
  const address = externalMarkdownUrl(href);
  if (address) void confirmTerminalLink(address);
}

/** The text of a page; it changes only with a new revision (and the language of its labels). */
const MarkdownPage = memo(function MarkdownPage({ page }: { page: Page }) {
  const { language } = useI18n();
  const { html, charts } = useMemo(() => renderPageMarkdown(page.content), [page.content, language]);
  const markup = useMemo(() => ({ __html: html }), [html]);
  const article = useRef<HTMLElement>(null);
  /** Where the charts of the markup on screen go. */
  const [slots, setSlots] = useState<{ html: string; places: HTMLElement[] } | null>(null);
  useLayoutEffect(() => {
    setSlots({ html, places: [...article.current!.querySelectorAll<HTMLElement>('.dash-chart-slot')] });
  }, [html]);
  return (
    <>
      <article ref={article} className="markdown-preview dash-page-text" onClick={onPageClick} onAuxClick={onPageClick} dangerouslySetInnerHTML={markup} />
      {slots?.html === html ? slots.places.map((place, n) => createPortal(<ChartBlock source={charts[n]} />, place, String(n))) : null}
    </>
  );
}, (a, b) => a.page.id === b.page.id && a.page.rev === b.page.rev);

/** `readOnly`: shown without the button that removes the page. */
export function PageView({ page, readOnly = false }: { page: Page; readOnly?: boolean }) {
  const { tr, language } = useI18n();
  const confirm = useConfirm();
  const s = useStore((st) => st.s);
  const sessionTitles = useStore((st) => st.ui.sessionTitles);
  const threads = useOwnerThreads([page]);
  const nameOf = useOwnerNames([page]);
  const owner = useMemo(() => cardOwner(page, s, sessionTitles, threads, tr, nameOf), [page, s, sessionTitles, threads, tr, nameOf]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);
  const remove = async () => {
    const confirmed = await confirm({
      title: tr('Usunąć stronę „{title}”?', { title: page.title }),
      message: tr('Strony nie da się przywrócić. Agent może dodać ją ponownie.'),
      confirmLabel: tr('Usuń stronę'),
      tone: 'danger',
    });
    if (confirmed) await userChange({ kind: 'pageRemove', id: page.id });
  };
  return (
    <section className={page.kind === 'html' ? 'dash-page dash-page--html' : 'dash-page'} aria-label={page.title} data-testid={`dashboard-page-${page.id}`}>
      <div className="dash-page-meta">
        <span className="dash-owner">
          {owner.provider ? <ProviderIcon provider={owner.provider} size={12} /> : null}
          <span className="dash-owner-name">{tr('Strona od {owner}', { owner: owner.label })}</span>
        </span>
        <span className="dash-updated" title={new Date(page.updatedAt).toLocaleString(language)}>
          {tr('Zaktualizowano {time}', { time: formatAgo(language, page.updatedAt, now) })}
        </span>
        {readOnly ? null : <IconButton className="dash-page-remove" icon="trash" size="sm" label={tr('Usuń stronę')} testId="dashboard-page-remove" onClick={() => { void remove(); }} />}
      </div>
      {page.kind === 'markdown' ? <MarkdownPage page={page} /> : <HtmlPageFrame page={page} />}
    </section>
  );
}
