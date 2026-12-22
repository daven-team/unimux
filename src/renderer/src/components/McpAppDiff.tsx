/** The change an agent asks to be allowed, as a diff of the file. Loaded on demand by the agent dialog. */
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { DiffLines, useUnifiedDiff } from './DiffLines';

/** Lines drawn before "Pokaż więcej". */
const FIRST_LINES = 400;

export default function McpAppDiff({ text }: { text: string }) {
  const { tr } = useI18n();
  const { shown, width, more, cut, showAll } = useUnifiedDiff(text, FIRST_LINES);
  return (
    <div className="mcp-app-diff" data-testid="mcp-app-diff">
      <DiffLines lines={shown} width={width} label={tr('Zmiany w pliku')} />
      {more && <Button variant="ghost" size="sm" icon="chevron-down" testId="mcp-app-diff-more" onClick={showAll}>{tr('Pokaż więcej')}</Button>}
      {!more && cut && <div className="mcp-app-diff-note">{tr('Diff przycięty')}</div>}
    </div>
  );
}
