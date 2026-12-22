/** The change an agent asks to be allowed, as a diff of the file. Loaded on demand by the agent dialog. */
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { DiffLines, useUnifiedDiff } from './DiffLines';

/** Lines drawn before "Pokaż więcej". */
const FIRST_LINES = 400;

export default function McpAppDiff({ text }: { text: string }) {
  const { tr } = useI18n();
  const { shown, width, total, more, showMore } = useUnifiedDiff(text, FIRST_LINES, true);
  return (
    <div className="mcp-app-diff" data-testid="mcp-app-diff">
      <DiffLines lines={shown} width={width} label={tr('Zmiany w pliku')} />
      {more && <div className="mcp-app-diff-note">
        {tr('Pokazano pierwsze {shown} z {total} linii różnic.', { shown: shown.length, total })}{' '}
        <Button variant="ghost" size="sm" icon="chevron-down" testId="mcp-app-diff-more" onClick={showMore}>{tr('Pokaż więcej')}</Button>
      </div>}
    </div>
  );
}
