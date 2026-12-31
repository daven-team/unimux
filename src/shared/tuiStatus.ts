// Approximate working / waiting signals for provider TUIs that report no turn end of their own (no hooks, no notify).
// The terminal manager feeds every output chunk and title change of such a cell through these two checks.

/**
 * CSI, OSC (BEL or ST terminated), DCS / SOS / PM / APC strings, and the other two- or three-byte ESC sequences. A string ends
 * at the next ESC at the latest, as in a terminal: looking for its end through the whole chunk froze the window for seconds
 * when many of them had none.
 */
const SEQUENCES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|(?=\x1b))|\x1b[PX^_][^\x1b]*(?:\x1b\\|(?=\x1b))|\x1b[ -/]*[0-~]/g;
/** A sequence cut off at the end of the chunk (its rest arrives with the next one). */
const CUT_SEQUENCE = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*|[PX^_][^\x1b]*|[ -/]*)$/;
/** C0 controls and DEL (tabs, line feeds and carriage returns count as whitespace below). */
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
/** Braille (every dot spinner) and the other spinner frames agent TUIs draw. */
const SPINNER = /[\u2800-\u28ff\u25d0\u25d1\u25d2\u25d3\u00b7\u2722\u2733\u2736\u273b\u273d]/;
/** Whitespace and box-drawing characters (U+2500 to U+257F): what a pure frame redraw leaves. */
const REDRAW_ONLY = /^[\s\u2500-\u257f]*$/;

/** The printable part of an output chunk: escape sequences and control characters removed. */
function printable(chunk: string): string {
  return chunk.replace(SEQUENCES, '').replace(CUT_SEQUENCE, '').replace(CONTROLS, '');
}

/**
 * Whether an output chunk of a provider TUI is work or only noise. Noise: nothing printable left once the escape
 * sequences are gone (cursor moves, mode switches), or in the alternate screen only whitespace and box-drawing
 * characters (a frame redraw). A spinner frame, or any other printable text, is work.
 */
export function tuiActivity(chunk: string, inAlternate: boolean): 'work' | 'noise' {
  const text = printable(chunk);
  if (text.trim() === '') return 'noise';
  if (SPINNER.test(text)) return 'work';
  if (inAlternate && REDRAW_ONLY.test(text)) return 'noise';
  return 'work';
}

/**
 * What a terminal title says about a provider TUI: true when it starts with a spinner frame or names work
 * (working, thinking), false when it names a pause (ready, idle, waiting), null when it says nothing.
 */
export function titleBusy(title: string): boolean | null {
  const t = title.trimStart();
  if (t !== '' && SPINNER.test(t[0]!)) return true;
  const lower = t.toLowerCase();
  if (lower.includes('working') || lower.includes('thinking')) return true;
  if (lower.includes('ready') || lower.includes('idle') || lower.includes('waiting')) return false;
  return null;
}
