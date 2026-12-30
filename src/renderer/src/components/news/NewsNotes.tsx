import { Fragment, useEffect, useRef, useState } from 'react';
import type { Inline } from '../../../../shared/changelog';
import type { News, NewsPoint } from '../../../../shared/news';
import { useI18n } from '../../i18n';
import { Button } from '../../ui/Button';
import { cx } from '../../ui/cx';

function Inlines({ items }: { items: Inline[] }) {
  return <>{items.map((item, i) => item.type === 'bold' ? <strong key={i}>{item.text}</strong> : item.type === 'code' ? <code key={i}>{item.text}</code> : <Fragment key={i}>{item.text}</Fragment>)}</>;
}

function Point({ point, isGrouped }: { point: NewsPoint; isGrouped: boolean }) {
  const { tr, language } = useI18n();
  const [isWhole, setWhole] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  // The button that was pressed is gone: the keys go on from its text.
  useEffect(() => { if (isWhole) text.current?.focus({ preventScroll: true }); }, [isWhole]);
  const Name = isGrouped ? 'h5' : 'h4';
  return (
    <li className={cx('news-point', !point.head && 'news-point--line')}>
      {point.head && <Name className="news-point__name">{point.head}</Name>}
      {point.text.length > 0 && (
        <p ref={text} tabIndex={isWhole ? -1 : undefined}>
          <Inlines items={point.text} />
          {point.more.length > 0 && <>{' '}{isWhole ? <Inlines items={point.more} />
            : <span lang={language}><Button variant="link" testId="news-more" aria-label={point.head ? `${tr('więcej')}: ${point.head}` : undefined} onClick={() => setWhole(true)}>{tr('więcej')}</Button></span>}</>}
        </p>
      )}
    </li>
  );
}

/** The notes of one version. `lang`: the language they are written in. */
export function NewsNotes({ news, lang }: { news: News; lang: string }) {
  const isGrouped = news.parts.some((part) => part.kind === 'group');
  return (
    <div className="news-text" lang={lang}>
      {news.lead.map((text, i) => <p key={i} className="news-lead"><Inlines items={text} /></p>)}
      {news.parts.map((part, i) => part.kind === 'group' ? <h4 key={i} className="news-group"><Inlines items={part.title} /></h4>
        : part.kind === 'text' ? <p key={i}><Inlines items={part.text} /></p>
          : <ul key={i} className="news-points">{part.points.map((point, j) => <Point key={j} point={point} isGrouped={isGrouped} />)}</ul>)}
    </div>
  );
}
