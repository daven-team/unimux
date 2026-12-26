/** The change an agent asks to be allowed, as a diff of the file: every line, as nobody allows what they have not seen. Loaded on
 *  demand by the agent dialog. */
import { useI18n } from '../i18n';
import { DiffLines, useUnifiedDiff } from './DiffLines';

export default function McpAppDiff({ text }: { text: string }) {
  const { tr } = useI18n();
  const { shown, width } = useUnifiedDiff(text, Infinity, true);
  return <div className="mcp-app-diff" data-testid="mcp-app-diff"><DiffLines lines={shown} width={width} label={tr('Zmiany w pliku')} /></div>;
}
