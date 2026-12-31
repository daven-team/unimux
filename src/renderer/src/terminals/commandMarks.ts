// The commands of a shell in its terminal, from the prompt marks it writes (OSC 133, shared/shellIntegration.ts): where to
// scroll for the command before or after, and what the last one printed. xterm moves its markers with the lines and drops
// them with the scrollback. Agents that draw on the full screen write no marks.
import type { IMarker, Terminal } from '@xterm/xterm';
import type { ShellMarkKind } from '../../../shared/shellIntegration';
import { readRows } from './bufferRows';

interface Command {
  prompt: IMarker;
  /** Where the line is typed (B), and where the output begins (C). cmd.exe never says C. */
  typed?: IMarker;
  output?: IMarker;
  end?: IMarker;
  /** The output did not end its last line. */
  endsMidLine?: boolean;
}

const MOST = 1000;

export class CommandMarks {
  private commands: Command[] = [];

  constructor(private readonly term: Terminal) {}

  /** Called while the terminal parses the mark, so the cursor is where the shell put it. */
  mark(kind: ShellMarkKind): void {
    if (this.term.buffer.active.type !== 'normal') return;
    const last = this.commands[this.commands.length - 1];
    if (kind !== 'A' && (!last || last.end)) return;
    const here = this.term.registerMarker(0);
    if (!here) return;
    if (kind === 'A') {
      // A prompt drawn anew (a resize, an empty line) on the same row is the same one.
      if (last && !last.output && last.prompt.line === here.line) { here.dispose(); return; }
      this.commands = this.commands.filter((c) => c.prompt.line >= 0).slice(-MOST);
      this.commands.push({ prompt: here });
    } else if (kind === 'B') last.typed = here;
    else if (kind === 'C') last.output = here;
    else { last.end = here; last.endsMidLine = this.term.buffer.active.cursorX > 0; }
  }

  get any(): boolean {
    return this.commands.some((c) => c.prompt.line >= 0);
  }

  /** Scrolls to the prompt above (-1) or below (1) the top of the view; below the last one is the end. */
  jump(dir: -1 | 1): boolean {
    if (!this.any || this.term.buffer.active.type !== 'normal') return false;
    const { viewportY } = this.term.buffer.active;
    const lines = this.commands.map((c) => c.prompt.line).filter((line) => line >= 0);
    const to = dir < 0 ? lines.reverse().find((line) => line < viewportY) : lines.find((line) => line > viewportY);
    if (to !== undefined) this.term.scrollToLine(to);
    else if (dir > 0) this.term.scrollToBottom();
    return true;
  }

  /** What the last command that printed something printed; null when no mark tells. */
  lastOutput(): string | null {
    if (this.term.buffer.active.type !== 'normal') return null;
    for (const { typed, output, end, endsMidLine } of [...this.commands].reverse()) {
      if (!end || end.line < 0) continue;
      const from = output && output.line >= 0 ? output.line : typed && typed.line >= 0 ? typed.line + 1 : -1;
      if (from < 0) continue;
      const text = readRows(this.term, from, end.line + (endsMidLine ? 1 : 0)).map((row, i) => (row.wrapped || i === 0 ? row.text : `\n${row.text}`)).join('').replace(/^\n+|\s+$/g, '');
      if (text) return text;
    }
    return null;
  }
}
