// The clock of clock.ts: wakes each sleeping game thread when it is due.
import { CLOCK_AT, CLOCK_COARSE, CLOCK_SLEEPERS, CLOCK_TIMES, clockNow } from './clock';
import { POOL } from './proto';

const MEASURE_EVERY = 5000;
// Chrome on Windows with fine timers still takes 2 ms for 1: a match then runs at 56 fps, and at 60 with this clock.
// It keeps a core busy, so with few of them only for waits that are really far off.
const FAR_OFF = navigator.hardwareConcurrency > 4 ? 1.3 : 2.5;
const pause = (Atomics as unknown as { pause?: () => void }).pause ?? (() => {});

self.onmessage = (ev: MessageEvent<{ shared: SharedArrayBuffer; measure: boolean }>) => {
  const { shared } = ev.data;
  const i32 = new Int32Array(shared, 0, CLOCK_AT + POOL), times = new Float64Array(shared, CLOCK_TIMES, POOL);
  if (ev.data.measure) measure(i32); else watch(i32, times);
};

/** Whether timed waits of 1 ms are far off now (the laptop unplugged, the window hidden...). In a worker of
 *  its own: it takes some coarse waits to know, and nobody would be woken during them. */
function measure(i32: Int32Array) {
  const own = new Int32Array(new SharedArrayBuffer(4));
  for (let fine = 0; ; Atomics.wait(own, 0, 0, MEASURE_EVERY)) {
    const took: number[] = [];
    for (let k = 0; k < 5; k++) { const t = performance.now(); Atomics.wait(own, 0, 0, 1); took.push(performance.now() - t); }
    const coarse = took.sort((a, b) => a - b)[2] > FAR_OFF ? 1 : 0;
    // back to the browser's own waits only when they are good for a while
    fine = coarse ? 0 : fine + 1;
    if (!coarse && fine < 4) continue;
    if (Atomics.exchange(i32, CLOCK_COARSE, coarse) !== coarse)
      self.postMessage(`[clock] a wait of 1 ms takes ${took[2].toFixed(1)} ms: ${coarse ? 'exact sleeps on' : 'the browser\'s own waits do'}`);
  }
}

function watch(i32: Int32Array, times: Float64Array) {
  const own = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    if (!Atomics.load(i32, CLOCK_COARSE) || !Atomics.load(i32, CLOCK_SLEEPERS)) {
      if (Atomics.load(i32, CLOCK_SLEEPERS) === 0) Atomics.wait(i32, CLOCK_SLEEPERS, 0, 1000);
      else if (!Atomics.load(i32, CLOCK_COARSE)) Atomics.wait(own, 0, 0, 20);
      continue;
    }
    const now = clockNow();
    let next = Infinity;
    for (let s = 0; s < POOL; s++) {
      if (Atomics.load(i32, CLOCK_AT + s) !== 1) continue;
      if (now >= times[s]) { Atomics.store(i32, CLOCK_AT + s, 0); Atomics.notify(i32, CLOCK_AT + s); }
      else if (times[s] < next) next = times[s];
    }
    // nobody due for longer than a tick can last: no need to watch until then (a new sleeper wakes this)
    if (next - now > 18) Atomics.wait(i32, CLOCK_SLEEPERS, Atomics.load(i32, CLOCK_SLEEPERS), 1);
    else for (let k = 0; k < 40; k++) pause();
  }
}
