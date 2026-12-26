/** Reads that follow a changing source, one at a time. */
export interface Reader {
  /** Reads again. During a read it only notes the wish: one more read follows, however many changes came. */
  again(): void;
  /** Nothing is shown and no read begins any more. */
  stop(): void;
}

/** Reads at once, shows every answer that comes, and reads again when asked to. A read that ran to its end is never lost. */
export function readAgain<T>(read: () => Promise<T>, show: (value: T) => void, fail: () => void = () => undefined): Reader {
  let isReading = false;
  let isWanted = false;
  let isStopped = false;
  const run = (): void => {
    isReading = true;
    isWanted = false;
    const ended = (tell: () => void) => {
      if (isStopped) return;
      tell();
      isReading = false;
      if (isWanted) run();
    };
    read().then((value) => ended(() => show(value)), () => ended(fail));
  };
  run();
  return {
    again() {
      if (isStopped) return;
      if (isReading) isWanted = true;
      else run();
    },
    stop() { isStopped = true; },
  };
}
