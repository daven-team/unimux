import { Fragment, useCallback, useEffect, useState } from 'react';
import { compareVersions, parseNotes, type Block, type ChangelogEntry, type ChangelogResult, type Inline } from '../../../shared/changelog';
import { useI18n } from '../i18n';
import { closeModal } from '../store';
import { useUpdateState } from './UpdateBadge';
import { Badge, Button, Callout, Dialog, EmptyState, Spinner, useHoldBusy } from '../ui';
import './changelog.css';

const RELEASES_PAGE = 'https://github.com/daven-team/unimux/releases';

function Inlines({ items }: { items: Inline[] }) {
  return <>{items.map((item, i) => item.type === 'bold' ? <strong key={i}>{item.text}</strong> : item.type === 'code' ? <code key={i}>{item.text}</code> : <Fragment key={i}>{item.text}</Fragment>)}</>;
}

function Notes({ markdown }: { markdown: string }) {
  const blocks: Block[] = parseNotes(markdown);
  return <>{blocks.map((block, i) => block.type === 'list'
    ? <ul key={i}>{block.items.map((item, j) => <li key={j}><Inlines items={item} /></li>)}</ul>
    : block.type === 'heading'
      ? <h4 key={i}><Inlines items={block.inlines} /></h4>
      : <p key={i}><Inlines items={block.inlines} /></p>)}</>;
}

/** "What's new": release notes of the repository's GitHub releases, newest first. */
export function ChangelogModal() {
  const { tr, language } = useI18n();
  const { currentVersion } = useUpdateState();
  const [result, setResult] = useState<ChangelogResult | null>(null);
  const [loading, setLoading] = useState(true);
  const spinning = useHoldBusy(loading, 700);

  const load = useCallback((force: boolean) => {
    setLoading(true);
    window.mc.getChangelog(force)
      .then(setResult)
      .catch((error) => setResult({ entries: [], stale: false, error: String(error) }))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => load(false), [load]);

  const date = (iso: string) => {
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? '' : new Intl.DateTimeFormat(language, { dateStyle: 'long' }).format(parsed);
  };
  const badge = (entry: ChangelogEntry) => {
    if (!currentVersion) return null;
    const order = compareVersions(entry.version, currentVersion);
    return order === 0 ? <Badge tone="ok">{tr('Zainstalowana')}</Badge> : order > 0 ? <Badge tone="accent">{tr('Nowa')}</Badge> : null;
  };

  return (
    <Dialog
      open
      onClose={closeModal}
      title={tr('Co nowego')}
      size="lg"
      initialFocus="dialog"
      testId="dialog-changelog"
      footer={<>
        {!result?.error && <Button testId="dialog-changelog-refresh" icon="refresh" loading={spinning} onClick={() => load(true)}>{tr('Odśwież')}</Button>}
        <Button testId="dialog-changelog-open-github" icon="external" onClick={() => window.mc.openExternal(RELEASES_PAGE)}>{tr('Otwórz na GitHubie')}</Button>
      </>}
    >
      <div className="changelog">
        {result?.error && (
          <Callout tone={result.stale ? 'warning' : 'danger'} actions={<Button size="sm" loading={spinning} onClick={() => load(true)}>{tr('Ponów')}</Button>}>
            {result.stale ? tr('Brak połączenia z GitHubem - pokazuję zapisaną kopię.') : tr('Nie udało się pobrać listy zmian.')}
          </Callout>
        )}
        {!result && loading && <div className="changelog-wait"><Spinner />{tr('Ładowanie listy zmian…')}</div>}
        {result && !result.entries.length && !result.error && <EmptyState icon="changelog" title={tr('Brak wpisów.')} />}
        {result?.entries.map((entry) => (
          <section key={entry.version} className="changelog-entry">
            <header>
              <h3>v{entry.version}</h3>
              {badge(entry)}
              <span className="changelog-date">{date(entry.date)}</span>
            </header>
            {entry.notes ? <Notes markdown={entry.notes} /> : <p>{tr('Brak opisu zmian.')}</p>}
          </section>
        ))}
      </div>
    </Dialog>
  );
}
