// A small full-screen program that takes the mouse the way Claude Code does: every tracking mode with SGR reports, rows that
// can be clicked, a selection of its own that goes out as OSC 52 when the button is released. Everything it gets is written to
// the file of its argument, one JSON line each. As in Claude Code 2.1.358 (its "1 shell" and the rows of its list of tasks), a
// row is clicked by a press and a release in one cell, without a move over it before; one report of a move with the button
// down into another cell makes a selection of it, of two signs at least. Keys: "f" redraws until the 512 KiB of history hold only redraws, "q" ends it.
const fs = require('fs');

const [, , log] = process.argv;
const rows = ['first row of the fake program', 'background task: npm run dev', 'workflow: release check', 'https://example.com/docs', 'edited src/a.ts:42'];
const TOP = 3;
const out = (text) => process.stdout.write(text);
const note = (event) => fs.appendFileSync(log, `${JSON.stringify(event)}\n`);
let status = 'ready';
let from = null;
let isDrag = false;

const draw = () => out(rows.map((row, i) => `\x1b[${TOP + i};3H${row}`).join('') + `\x1b[1;1H\x1b[2K[tui] ${status} ${process.stdout.columns}x${process.stdout.rows}`);

process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
out('\x1b[?1049h\x1b[2J\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1004h\x1b[?2004h\x1b[?25l');
draw();
note({ type: 'start' });
process.stdout.on('resize', () => { out('\x1b[2J'); draw(); });

process.stdin.on('data', (data) => {
  for (const [, code, x, y, end] of data.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)) {
    const event = { type: 'mouse', code: Number(code), x: Number(x), y: Number(y), down: end === 'M' };
    note(event);
    if (event.code === 0 && event.down) { from = event; isDrag = false; }
    else if (event.code === 32 && from) isDrag ||= from.x !== event.x || from.y !== event.y;
    else if (event.code === 0 && from) {
      const row = rows[from.y - TOP];
      if (!isDrag && from.x === event.x && from.y === event.y) status = row ? `clicked ${from.y - TOP}` : 'clicked nothing';
      else if (row) {
        const text = row.slice(Math.min(from.x, event.x) - 3, Math.max(from.x, event.x) - 2);
        status = `selected ${text.length}`;
        out(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
      }
      from = null;
      draw();
    }
  }
  const typed = data.replace(/\x1b\[[<?]?[\d;]*[A-Za-z~]/g, '');
  if (typed) note({ type: 'keys', data: typed });
  if (typed.includes('f')) {
    const filler = 'x'.repeat(60);
    out(Array.from({ length: 9000 }, (_, i) => `\x1b[${10 + (i % 8)};3H${filler} ${String(i).padStart(5)}`).join(''));
    status = 'redrawn';
    draw();
  }
  if (typed.includes('q')) {
    out('\x1b[?25h\x1b[?2004l\x1b[?1004l\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1049l');
    process.exit(0);
  }
});
