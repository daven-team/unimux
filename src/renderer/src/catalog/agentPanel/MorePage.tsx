/** What only few people look for: the big editor of the agent, and what helps when something is wrong with the chat. */
import type { ChatThread } from '../../../../shared/chat';
import { copyDiagnostics } from '../../agent/diagnostics';
import { deleteMedia } from '../../agent/mediaSpace';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { ItemButton } from '../../ui/Item';
import { RowCard } from '../../ui/RowCard';
import { PanelPage } from './PanelPage';

export function MorePage({ thread, onEditor, onBack }: { thread: ChatThread | null; /** An agent with a file has it. */ onEditor?: () => void; onBack: () => void }) {
  const { tr } = useI18n();
  return (
    <PanelPage title={tr('Więcej')} onBack={onBack}>
      <RowCard>
        {onEditor && <ItemButton iconRight={null} media={<Icon name="edit" size={16} />} title={tr('Otwórz edytor agenta')} testId="agent-panel-editor" onClick={onEditor} />}
        {thread && <ItemButton iconRight={null} media={<Icon name="copy" size={16} />} title={tr('Kopiuj diagnostykę')} testId="chat-diagnostics" onClick={() => void copyDiagnostics(thread.id)} />}
        {thread && <ItemButton iconRight={null} media={<Icon name="trash" size={16} />} title={tr('Usuń obrazy i pliki tego czatu')} testId="chat-delete-media" onClick={() => void deleteMedia(thread.id)} />}
      </RowCard>
    </PanelPage>
  );
}
