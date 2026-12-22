// "O tych szacunkach": what the amounts on the Usage page are, what they leave out and where the prices come from.
import { Fragment } from 'react';
import { providerDisplayName } from '../../../shared/providers';
import { formatDay, PRICE_SOURCES } from '../../../shared/usageView';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Icon } from '../ui/Icon';
import { uiLanguage, useUiText } from '../ui/text';

export interface UsageAboutProps {
  /** The day of the oldest price check (`UsageReport.pricesVerifiedAt`); empty while it is not known. */
  verifiedAt: string;
  /** Opens a price page in the browser; without it the sources are plain names. */
  onOpenSource?: (url: string) => void;
}

export function UsageAbout({ verifiedAt, onOpenSource }: UsageAboutProps) {
  const tr = useUiText();
  return (
    <Card padding="none">
      <details className="usage-about" data-testid="usage-about">
        <summary className="usage-about-head">
          <span className="usage-about-chevron"><Icon name="chevron-right" size={14} /></span>
          <h2 className="usage-about-title">{tr('O tych szacunkach')}</h2>
        </summary>
        <ul className="usage-about-list">
          <li>{tr('Kwoty to wartość według cenników API dostawców, a nie rachunek.')}</li>
          <li>{tr('Nie obejmują podatków, opłat za narzędzia i wyszukiwanie w sieci ani cen regionalnych.')}</li>
          <li>{tr('Odczyty z cache są tańsze. Trafienia w cache to odczyty z cache podzielone przez całe wejście: odczyty, nowe tokeny i zapisy do cache.')}</li>
          {verifiedAt ? (
            <li>
              {tr('Ceny sprawdzone {date}. Źródła:', { date: formatDay(verifiedAt, uiLanguage()) })}{' '}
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
          <li>{tr('Modele bez ceny nie są wyceniane.')}</li>
        </ul>
      </details>
    </Card>
  );
}
