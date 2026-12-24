import { externalMarkdownUrl } from '../../components/MarkdownPreview';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { Spinner } from '../../ui/Spinner';
import { handleMarkdownClick } from '../markdownClick';
import type { CardProps } from './entries';

export function WebSearchCard({ entry: { item, streaming } }: CardProps<'webSearch'>) {
  const { tr } = useI18n();
  const follow = (e: React.MouseEvent) => handleMarkdownClick(e, { threadId: '', media: [] });
  return (
    <div className="chat-step">
      <div className="chat-step__head">
        <Icon name="search" size={12} />
        <span className="chat-step__query">{item.query}</span>
        {streaming && <Spinner size={12} label={tr('pracuje')} />}
      </div>
      {item.results && item.results.length > 0 && (
        <ul className="chat-step__links" onClick={follow} onAuxClick={follow}>
          {item.results.map(({ title, url }, i) => {
            const href = externalMarkdownUrl(url);
            return <li key={i}>{href ? <a href={href} title={href}>{title || href}</a> : title || url}</li>;
          })}
        </ul>
      )}
    </div>
  );
}
