import { useContext, useMemo } from 'react';
import { useI18n } from '../../i18n';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { CodeBox } from '../../ui/CodeBox';
import { Spinner } from '../../ui/Spinner';
import { formatDuration, OUTPUT_PREVIEW_LINES, plainOutput, tailLines } from '../chatText';
import { itemKey, useExpanded, type CardProps } from './entries';
import { shownPath } from './paths';
import { StepPictures } from './StepPictures';
import { RefusedSteps } from './threadContext';

export function CommandCard({ entry: { item, streaming }, expanded, cwd }: CardProps<'command'>) {
  const { tr } = useI18n();
  const [open, toggle] = useExpanded(itemKey(item), expanded);
  const { command, exitCode, durationMs, outputTail, isError, media = [] } = item;
  const output = useMemo(() => plainOutput(outputTail), [outputTail]);
  const { text, cut } = tailLines(output, OUTPUT_PREVIEW_LINES);
  const isRefused = useContext(RefusedSteps).has(item);
  const folder = shownPath(item.cwd, cwd);
  return (
    <Card padding="none" className="chat-card">
      <div className="chat-card__head">
        <div className="chat-command" title={item.cwd || undefined}>
          {/* The folder of the thread says nothing new. */}
          {folder && folder !== '.' && <div className="chat-command__cwd">{folder}</div>}
          <div className="chat-command__text">{command}</div>
        </div>
        {streaming && <Spinner size={14} label={tr('pracuje')} />}
        {exitCode !== null && (exitCode === 0 ? <span className="chat-card__note">{tr('Kod wyjścia {code}', { code: exitCode })}</span> : <Badge tone="danger">{tr('Kod wyjścia {code}', { code: exitCode })}</Badge>)}
        {isError && exitCode === null && !isRefused && <Badge tone="danger">{tr('błąd')}</Badge>}
        {durationMs !== null && <span className="chat-card__note">{formatDuration(durationMs)}</span>}
      </div>
      {output && <CodeBox flush className="chat-output" label={tr('Wynik polecenia')}>{open ? output : text}</CodeBox>}
      {cut > 0 && (
        <Button className="chat-card__more" variant="ghost" size="sm" icon={open ? 'collapse' : 'chevron-down'} aria-expanded={open} testId="chat-output-more" onClick={toggle}>
          {tr(open ? 'Pokaż mniej' : 'Pokaż więcej')}
        </Button>
      )}
      <StepPictures items={media} />
    </Card>
  );
}
