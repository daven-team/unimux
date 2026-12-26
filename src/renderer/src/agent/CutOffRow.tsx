/** The chats that the end of unimux cut off, as one row with one button. Nothing goes on by itself: it uses the limit. */
import { useState } from 'react';
import { namesList } from '../../../shared/agentWork';
import type { ChatThread } from '../../../shared/chat';
import { useAgentLooks } from '../catalog/agentLooks';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { Icon } from '../ui/Icon';
import { SubChatRow } from './ChatRows';
import { failureText } from './chatErrors';
import { continueAll, useContinuing } from './continueAll';
import { ListRow, RowTile } from './ListRow';
import { useThreadTitle } from './threadMarks';

/** `left`: those of `threads` that still wait; the others just went on and stay a moment longer. */
export function CutOffRow({ threads, left, now }: { threads: readonly ChatThread[]; left: readonly ChatThread[]; now: number }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const titleOf = useThreadTitle();
  const [isOpen, setOpen] = useState(false);
  const isUnderWay = useContinuing(({ ids }) => left.every(({ id }) => ids.includes(id)));
  useAgentLooks(threads);

  async function run(): Promise<void> {
    const names = (some: readonly ChatThread[]) => namesList(some.map(titleOf));
    const asking = left.filter((t) => t.openQuestions);
    const free = left.filter((t) => t.permission === 'full');
    if (asking.length + free.length > 0) {
      const isSure = await confirm({
        title: tr('Kontynuować przerwane czaty ({count})?', { count: left.length }),
        message: [
          ...(free.length > 0 ? [tr('Mają pełny dostęp do komputera: {names}.', { names: names(free) })] : []),
          ...(asking.length > 0 ? [tr('Mają pytanie bez odpowiedzi: {names}.', { names: names(asking) })] : []),
        ].join(' '),
        confirmLabel: tr('Kontynuuj wszystkie'),
      });
      if (!isSure) return;
    }
    await continueAll(left, (failed) => {
      const reasons = new Set(failed.map(({ failure }) => tr(failureText(failure))));
      toast([tr('Nie udało się wznowić: {names}.', { names: names(failed.map(({ thread }) => thread)) }), ...reasons].join(' '), 'error');
    });
  }

  return (
    <>
      <ListRow
        testId="need-cut-off"
        aria-level={1}
        aria-expanded={isOpen}
        media={<RowTile mark={left.length > 0 ? 'ask' : undefined}><Icon name="chat" size={16} /></RowTile>}
        name={tr('Przerwane: {count}', { count: left.length })}
        action={left.length > 0 && (
          <span onClick={(e) => e.stopPropagation()}>
            <Button variant="link" size="sm" testId="need-cut-off-continue" loading={isUnderWay} onClick={() => void run()}>{tr('Kontynuuj wszystkie')}</Button>
          </span>
        )}
        now={now}
        onClick={() => setOpen(!isOpen)}
      />
      {isOpen && threads.map((thread) => <SubChatRow key={thread.id} thread={thread} now={now} isAlone />)}
    </>
  );
}
