/** The chats that the end of unimux cut off, as one row with one button. Nothing goes on by itself: it uses the limit. */
import { useState } from 'react';
import { namesList } from '../../../shared/agentWork';
import type { ChatThread } from '../../../shared/chat';
import { useI18n } from '../i18n';
import { toast } from '../store';
import { Button } from '../ui/Button';
import { useConfirm } from '../ui/ConfirmDialog';
import { Icon } from '../ui/Icon';
import { SubChatRow } from './ChatRows';
import { continueAll, useContinuing } from './continueAll';
import { ListRow, RowTile } from './ListRow';
import { useThreadTitle } from './threadMarks';

export function CutOffRow({ threads, now }: { threads: readonly ChatThread[]; now: number }) {
  const { tr } = useI18n();
  const confirm = useConfirm();
  const titleOf = useThreadTitle();
  const [isOpen, setOpen] = useState(false);
  const isUnderWay = useContinuing(({ ids }) => threads.every(({ id }) => ids.includes(id)));

  async function run(): Promise<void> {
    const names = (some: readonly ChatThread[]) => namesList(some.map(titleOf));
    const asking = threads.filter((t) => t.openQuestions);
    const free = threads.filter((t) => t.permission === 'full');
    if (asking.length + free.length > 0) {
      const isSure = await confirm({
        title: tr('Kontynuować przerwane czaty ({count})?', { count: threads.length }),
        message: [
          ...(free.length > 0 ? [tr('Mają pełny dostęp do komputera: {names}.', { names: names(free) })] : []),
          ...(asking.length > 0 ? [tr('Mają pytanie bez odpowiedzi: {names}.', { names: names(asking) })] : []),
        ].join(' '),
        confirmLabel: tr('Kontynuuj wszystkie'),
      });
      if (!isSure) return;
    }
    await continueAll(threads, (thread) => toast(tr('Nie udało się wznowić: {names}.', { names: titleOf(thread) }), 'error'));
  }

  return (
    <>
      <ListRow
        testId="need-cut-off"
        aria-level={1}
        aria-expanded={isOpen}
        media={<RowTile mark="ask"><Icon name="chat" size={16} /></RowTile>}
        name={tr('Przerwane: {count}', { count: threads.length })}
        action={(
          <span onClick={(e) => e.stopPropagation()}>
            <Button variant="link" size="sm" testId="need-cut-off-continue" loading={isUnderWay} onClick={() => void run()}>{tr('Kontynuuj wszystkie')}</Button>
          </span>
        )}
        now={now}
        onClick={() => setOpen(!isOpen)}
      />
      {isOpen && threads.map((thread) => <SubChatRow key={thread.id} thread={thread} now={now} />)}
    </>
  );
}
