// The app on a Win32 desktop of its own (own-desktop.ps1): real windows, clicks and focus that nobody at the computer sees or
// feels. Everything there ends with `close()` and with this process.
//
//   const desktop = new OwnDesktop();
//   const child = launchApp({ ..., offscreen: false, ownDesktop: desktop.spawn });
//   await desktop.started; await desktop.ask('front');
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export class OwnDesktop {
  #answers = [];

  /** For `launchApp`. */
  spawn = (binary, env) => {
    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = join(import.meta.dirname, 'own-desktop.ps1');
    this.child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, binary], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      const { resolve, reject } = this.#answers.shift() ?? {};
      const answer = JSON.parse(line);
      if ('error' in answer) reject?.(new Error(answer.error)); else resolve?.(answer.value);
    });
    this.child.once('exit', () => this.#answers.splice(0).forEach(({ reject }) => reject(new Error('the desktop is gone'))));
    /** The process id of the app. */
    this.started = this.#next();
    return this.child;
  };

  #next() { return new Promise((resolve, reject) => { this.#answers.push({ resolve, reject }); }); }

  /**
   * `come [wide|full|x y width height]`: a window with a text field comes to the front (over the edges of the screen, filling it, or
   * without a frame at this place) and the answer is the size of the screen; `front`: has it still the keyboard,
   * and how often did it lose it; `hit x y`: the window there, `over x y`: its class; `stir`: as if another one came; `click window x y [right]` (3: no activation); `post window message w l`;
   * `children window`: with their places; `buttons window`: as a screen reader finds them, and `press window index`.
   * `run file|log`: the program of `unimux-control/tests/desktop` starts there too, and the answer is its process id;
   * `windows`: all that can be seen, the top one first; `keys window`: which windows of its thread are active and have the focus (Windows
   * knows no foreground window on such a desktop); `mine`: the window of `come`.
   * `pass class x y width height ms [front] [top] [tool] [cloak] [glass] [alpha=0-255]`: another window with this name of a class is
   * there for so long, on top; `front`: Windows says that it came to the front; `top`: it stays above the others that do;
   * `glass`: it draws every point itself.
   */
  ask(...command) {
    const answer = this.#next();
    this.child.stdin.write(`${command.join(' ')}\n`);
    return answer;
  }

  close() { this.child?.stdin.end(); }
}
