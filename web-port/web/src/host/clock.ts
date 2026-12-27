// Exact short sleeps for the game's threads. The game sleeps for a millisecond or less all the time, and
// a browser's timed wait can last until the system's next tick: 15.6 ms on Windows whenever Chrome doesn't
// ask for finer ones, which it never does on battery. Everything that polls then crawls: sound, loading,
// the graphics thread. So one worker (clock-worker.ts) watches the clock for all the others and wakes
// each at its time; a wake-up by another thread is exact. It keeps a core busy, so it does that only
// while timed waits are late (a second one measures them, clock-worker.ts), and only near a time that is due.
//
// Shared: Int32 [0] coarse (1: use this clock), [1] sleepers, then from CLOCK_AT per worker:
// Int32 state (1 asleep), and from CLOCK_TIMES a Float64 per worker: when it is due.
import { POOL } from './proto';

export const CLOCK_COARSE = 0, CLOCK_SLEEPERS = 1, CLOCK_AT = 2;
export const CLOCK_TIMES = 8 * Math.ceil((CLOCK_AT + POOL) / 2);
export const CLOCK_BYTES = CLOCK_TIMES + 8 * POOL;
/** A sleep longer than this is the browser's own: some milliseconds more don't matter. */
const LONGEST = 40;

export const clockNow = () => performance.timeOrigin + performance.now();

export function sleeper(shared: SharedArrayBuffer, slot: number): (ms: number) => void {
  const i32 = new Int32Array(shared, 0, CLOCK_AT + POOL), times = new Float64Array(shared, CLOCK_TIMES, POOL);
  const own = new Int32Array(new SharedArrayBuffer(4)), at = CLOCK_AT + slot;
  return ms => {
    if (!(ms > 0)) return;
    if (ms > LONGEST || !Atomics.load(i32, CLOCK_COARSE)) { Atomics.wait(own, 0, 0, ms); return; }
    times[slot] = clockNow() + ms;
    Atomics.store(i32, at, 1);
    Atomics.add(i32, CLOCK_SLEEPERS, 1);
    Atomics.notify(i32, CLOCK_SLEEPERS);
    // the timeout: only if the clock worker is held up
    Atomics.wait(i32, at, 1, ms + 20);
    Atomics.store(i32, at, 0);
    Atomics.sub(i32, CLOCK_SLEEPERS, 1);
  };
}
