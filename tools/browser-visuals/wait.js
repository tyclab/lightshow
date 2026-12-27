const SHORT_MS = 40, TIMER_TICK_MS = 16;

// A system timer may fire only on its own tick (15.6 ms on Windows), which turns a frame's 23 ms wait into 31:
// a short wait sleeps on the timer while more than two ticks are left and spends the rest yielding to I/O.
export async function sleep(ms, { now = () => performance.now(), timer = setTimeout, turn = setImmediate } = {}) {
  if (!(ms > 0)) return;
  if (ms >= SHORT_MS) { await new Promise(resolve => timer(resolve, Math.ceil(ms))); return; }
  const until = now() + ms;
  if (ms > 2 * TIMER_TICK_MS) await new Promise(resolve => timer(resolve, ms - 2 * TIMER_TICK_MS));
  while (now() < until) await new Promise(resolve => turn(resolve));
}
