/**
 * Starts a clock of the CPU time this process uses and returns how many ms it used since. The bounds on how much work a call
 * may do read this one: on a busy machine a call of 1 ms can wait hundreds of ms for its turn, and a wall clock counts that.
 */
export function cpuTimer(): () => number {
  const start = process.cpuUsage();
  return () => { const { user, system } = process.cpuUsage(start); return (user + system) / 1000; };
}
