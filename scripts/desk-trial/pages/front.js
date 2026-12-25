// Stands for the main page of unimux: it asks for terminal output without a pause, as the grid does, and keeps the longest
// silence between two answers. Nothing runs until the trial starts it.
const { invoke } = window.__TAURI_INTERNALS__;
let run = false;
let last = 0;
let worst = 0;
let count = 0;

async function pull() {
  while (run) {
    await invoke('pull');
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
    count += 1;
  }
}

window.trial = {
  start() {
    if (run) return;
    run = true;
    last = performance.now();
    pull();
  },
  stop() { run = false; },
  /** The longest silence since the last call. */
  take() {
    const out = { worst: Math.round(Math.max(worst, run ? performance.now() - last : 0)), count };
    worst = 0;
    count = 0;
    return out;
  },
};
invoke('page', { what: 'ready', data: 'front' });
