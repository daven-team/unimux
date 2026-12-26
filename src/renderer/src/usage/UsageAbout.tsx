// "O tych kwotach": what the amounts of the Usage page are and leave out, where the prices come from, and the numbers few look for.
import { Fragment } from 'react';
import { providerDisplayName } from '../../../shared/providers';
import type { UsageReport } from '../../../shared/usageLedger';
import type { MessageKey } from '../../../shared/i18n';
import { formatDay, PRICE_SOURCES, usageGaps, usageSums } from '../../../shared/usageView';
import { modelNameOf } from '../models/modelNames';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { uiLanguage, useUiText } from '../ui/text';

export interface UsageAboutProps {
  report: UsageReport;
  /** The first day that was counted. */
  historyFrom?: string | null;
  providerName: (id: string) => string;
  /** Opens a price page in the browser; without it the sources are plain names. */
  onOpenSource?: (url: string) => void;
  onClose: () => void;
}

const FACTS = [['cache', 'Trafienia w cache'], ['saved', 'Oszczędność na planach'], ['value', 'Wartość za 1 $']] as const satisfies readonly (readonly [string, MessageKey])[];

export function UsageAbout({ report, historyFrom, providerName, onOpenSource, onClose }: UsageAboutProps) {
  const tr = useUiText();
  const lang = uiLanguage();
  const sums = usageSums(report, lang);
  const { pricesVerifiedAt } = report;
  return (
    <Dialog open title={tr('O tych kwotach')} onClose={onClose} testId="usage-about">
      <dl className="usage-facts">
        {FACTS.map(([id, label]) => (
          <div key={id} data-testid={`usage-figure-${id}`}>
            <dt>{tr(label)}</dt>
            <dd>{sums[id] ?? tr('nieznane')}</dd>
          </div>
        ))}
      </dl>
      <ul className="usage-about-list">
        {historyFrom ? <li>{tr('Historia od {date}', { date: formatDay(historyFrom, lang) })}</li> : null}
        {usageGaps(report, providerName, modelNameOf).map((note) => <li key={note.key}>{tr(note.key, note.params)}</li>)}
        <li>{tr('Kwoty to wartość według cenników API dostawców, a nie rachunek.')}</li>
        <li>{tr('Nie obejmują podatków, opłat za narzędzia i wyszukiwanie w sieci ani cen regionalnych.')}</li>
        <li>{tr('Odczyty z cache są tańsze. Trafienia w cache to odczyty z cache podzielone przez całe wejście: odczyty, nowe tokeny i zapisy do cache.')}</li>
        {pricesVerifiedAt ? (
          <li>
            {tr('Ceny sprawdzone {date}. Źródła:', { date: formatDay(pricesVerifiedAt, lang) })}{' '}
            {PRICE_SOURCES.map(({ provider, url }, i) => {
              const name = providerDisplayName(provider, {});
              return (
                <Fragment key={provider}>
                  {i > 0 ? ', ' : null}
                  {onOpenSource ? <Button variant="link" size="sm" title={url} testId={`usage-source-${provider}`} onClick={() => onOpenSource(url)}>{name}</Button> : name}
                </Fragment>
              );
            })}
          </li>
        ) : null}
      </ul>
    </Dialog>
  );
}
