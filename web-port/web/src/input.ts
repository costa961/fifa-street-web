// Controllers for the game: the browser's gamepads (Gamepad API, "standard" mapping = the Xbox
// layout) and the keyboard as a pad, written once per animation frame into the block the runtime
// reads (runtime/web_input.cpp: WebInput). Pad 0 is the first gamepad merged with the keyboard.
//
// The bindings are the player's (the start page's Controls, remembered in this browser): one key per
// pad input (Enter is always A too, for the menus), and which gamepad button is which pad input.
//
// Local co-op (the game's own: a 2nd controller's B joins as player 2): controllers 1-4 are the gamepads in
// order, the keyboard with the first one. With "the keyboard plays player 2" (keyboardPlayer() = 2) and a
// gamepad connected, the first gamepad is controller 1, the keyboard controller 2, the other gamepads 3-4.

// XINPUT_GAMEPAD_* bits
const B = { UP: 0x0001, DOWN: 0x0002, LEFT: 0x0004, RIGHT: 0x0008, START: 0x0010, BACK: 0x0020, LS: 0x0040, RS: 0x0080,
  LB: 0x0100, RB: 0x0200, A: 0x1000, BB: 0x2000, X: 0x4000, Y: 0x8000 } as const;

// ---- the gamepad: which "standard" button (0-15; 6 / 7 are the triggers) is which pad input ----
/** The gamepad's pad inputs, in the order the Controls table shows them (the sticks are not remapped). */
export const PAD_ACTIONS = [
  ['a', 'A'], ['x', 'X'], ['b', 'B'], ['y', 'Y'],
  ['lb', 'LB'], ['rb', 'RB'], ['lt', 'LT'], ['rt', 'RT'],
  ['start', 'Start'], ['back', 'Back'],
  ['up', 'D-pad up'], ['down', 'D-pad down'], ['left', 'D-pad left'], ['right', 'D-pad right'],
  ['ls', 'Left stick click'], ['rs', 'Right stick click'],
] as const;
export type PadAction = typeof PAD_ACTIONS[number][0];
export type PadBindings = Record<PadAction, number>;   // pad input -> Gamepad.buttons index
export const DEFAULT_PAD: PadBindings = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, back: 8, start: 9, ls: 10, rs: 11,
  up: 12, down: 13, left: 14, right: 15 };
const PAD_KEY = 'fifastreet-pad';
export function loadPadBindings(): PadBindings {
  const b: PadBindings = { ...DEFAULT_PAD };
  try {
    const saved = JSON.parse(localStorage.getItem(PAD_KEY) ?? '{}') as Partial<PadBindings>;
    for (const [a] of PAD_ACTIONS) if (Number.isInteger(saved[a]) && saved[a]! >= 0 && saved[a]! < 16) b[a] = saved[a]!;
  } catch { /* defaults */ }
  return b;
}
export function savePadBindings(b: PadBindings) {
  try { localStorage.setItem(PAD_KEY, JSON.stringify(b)); } catch { /* no storage */ }
}
/** A "standard" gamepad button's name, in the Xbox layout. */
export function padButtonName(i: number): string {
  return ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'Left stick', 'Right stick', 'D-pad ↑', 'D-pad ↓', 'D-pad ←', 'D-pad →'][i] ?? `Button ${i}`;
}
const PAD_BIT: Record<PadAction, number> = { a: B.A, b: B.BB, x: B.X, y: B.Y, lb: B.LB, rb: B.RB, lt: 0, rt: 0, start: B.START, back: B.BACK,
  up: B.UP, down: B.DOWN, left: B.LEFT, right: B.RIGHT, ls: B.LS, rs: B.RS };

/** The keyboard's pad inputs, in the order the Controls table shows them. */
export const ACTIONS = [
  ['lsUp', 'Left stick up'], ['lsDown', 'Left stick down'], ['lsLeft', 'Left stick left'], ['lsRight', 'Left stick right'],
  ['a', 'A'], ['x', 'X'], ['b', 'B'], ['y', 'Y'],
  ['lb', 'LB'], ['rb', 'RB'], ['lt', 'LT'], ['rt', 'RT'],
  ['start', 'Start'], ['back', 'Back'],
  ['up', 'D-pad up'], ['down', 'D-pad down'], ['left', 'D-pad left'], ['right', 'D-pad right'],
  ['rsUp', 'Right stick up'], ['rsDown', 'Right stick down'], ['rsLeft', 'Right stick left'], ['rsRight', 'Right stick right'],
  ['ls', 'Left stick click'], ['rs', 'Right stick click'],
] as const;
export type Action = typeof ACTIONS[number][0];
export type Bindings = Record<Action, string>;   // action -> KeyboardEvent.code

export const DEFAULT_BINDINGS: Bindings = {
  lsUp: 'KeyW', lsDown: 'KeyS', lsLeft: 'KeyA', lsRight: 'KeyD',
  a: 'Space', x: 'KeyJ', b: 'KeyK', y: 'KeyI', lb: 'KeyU', rb: 'KeyO', lt: 'KeyQ', rt: 'KeyE',
  start: 'Escape', back: 'Tab', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  rsUp: 'KeyT', rsDown: 'KeyG', rsLeft: 'KeyV', rsRight: 'KeyH', ls: 'KeyZ', rs: 'KeyC',
};

const STORAGE_KEY = 'fifastreet-keys';
/** Keys the game can't have: the page's own (full screen, the in-game options panel, the problem report). */
export const RESERVED_KEYS = new Set(['KeyF', 'F11', 'F12', 'F2', 'F8']);

export function loadBindings(): Bindings {
  const b: Bindings = { ...DEFAULT_BINDINGS };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Bindings>;
    for (const [a] of ACTIONS) if (typeof saved[a] === 'string' && !RESERVED_KEYS.has(saved[a]!)) b[a] = saved[a]!;
  } catch { /* defaults */ }
  return b;
}

const KEYBOARD_PLAYER_KEY = 'fifastreet-keyboard-player';
/** Which player the keyboard plays (1, or 2 next to a gamepad playing 1): the start page's Controls. */
export function keyboardPlayer(): 1 | 2 {
  try { return localStorage.getItem(KEYBOARD_PLAYER_KEY) === '2' ? 2 : 1; } catch { return 1; }
}
export function setKeyboardPlayer(player: 1 | 2) {
  try { localStorage.setItem(KEYBOARD_PLAYER_KEY, String(player)); } catch { /* no storage */ }
}

export function saveBindings(b: Bindings) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(b)); } catch { /* no storage */ }
}

/** A key's name for people ("KeyW" -> "W", "ArrowUp" -> "↑"). */
export function keyName(code: string): string {
  const names: Record<string, string> = { Space: 'Space', Escape: 'Esc', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl', AltLeft: 'Left Alt',
    AltRight: 'Right Alt', Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab' };
  if (names[code]) return names[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}

const BUTTON_OF: Partial<Record<Action, number>> = { a: B.A, b: B.BB, x: B.X, y: B.Y, lb: B.LB, rb: B.RB, start: B.START, back: B.BACK,
  up: B.UP, down: B.DOWN, left: B.LEFT, right: B.RIGHT, ls: B.LS, rs: B.RS };

/** One controller as the game reads it (XINPUT_GAMEPAD): connected, buttons, triggers 0-255, sticks -32768..32767 (up +). */
export type PadState = [connected: number, buttons: number, lt: number, rt: number, lx: number, ly: number, rx: number, ry: number];
export const NO_PAD: PadState = [0, 0, 0, 0, 0, 0, 0, 0];

const axis = (v: number) => {
  const dead = 0.15;
  if (Math.abs(v) < dead) return 0;
  const s = (Math.abs(v) - dead) / (1 - dead) * Math.sign(v);
  return Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
};

/** A gamepad's state through the player's button bindings. */
function gamepadState(g: Gamepad, padBindings: PadBindings): PadState {
  let buttons = 0;
  for (const [a, bit] of Object.entries(PAD_BIT) as [PadAction, number][]) if (bit && g.buttons[padBindings[a]]?.pressed) buttons |= bit;
  const trigger = (i: number) => { const b = g.buttons[i]; return Math.round((b ? Math.max(b.value, b.pressed ? 1 : 0) : 0) * 255); };
  return [1, buttons, trigger(padBindings.lt), trigger(padBindings.rt),
    axis(g.axes[0] ?? 0), -axis(g.axes[1] ?? 0), axis(g.axes[2] ?? 0), -axis(g.axes[3] ?? 0)];   // XInput: up is positive
}

/** The keyboard's keys held (KeyboardEvent.code) added to a pad, through the player's key bindings. */
function addKeyboard(pad: PadState, keys: Set<string>, bindings: Bindings): PadState {
  const held = (a: Action) => keys.has(bindings[a]);
  const keyAxis = (neg: Action, pos: Action) => (held(pos) ? 32767 : 0) - (held(neg) ? 32767 : 0);
  let [, buttons, lt, rt, lx, ly, rx, ry] = pad;
  for (const [a, bit] of Object.entries(BUTTON_OF) as [Action, number][]) if (held(a)) buttons |= bit;
  if (keys.has('Enter') || keys.has('NumpadEnter')) buttons |= B.A;
  if (held('lt')) lt = 255;
  if (held('rt')) rt = 255;
  const kx = keyAxis('lsLeft', 'lsRight'), ky = keyAxis('lsDown', 'lsUp');
  if (kx || ky) { lx = kx; ly = ky; }
  const krx = keyAxis('rsLeft', 'rsRight'), kry = keyAxis('rsDown', 'rsUp');
  if (krx || kry) { rx = krx; ry = kry; }
  return [1, buttons, lt, rt, lx, ly, rx, ry];
}

/** The keyboard's keys the game uses (the player's bindings, and Enter for A). */
function keyboardKeys(bindings: Bindings): (code: string) => boolean {
  const bound = new Set(Object.values(bindings));
  return code => bound.has(code) || code === 'Enter' || code === 'NumpadEnter';
}

const MAGIC = 0x504E4957, PAD_BYTES = 20, PADS_AT = 8, HIDDEN_AT = PADS_AT + 4 * PAD_BYTES;

export interface GameInput {
  /** The game held and its input off (the in-game options panel), or running again. */
  setPaused(paused: boolean): void;
  /** The game goes on but sees no button (an online co-op client waiting at the main menu for the host). */
  setBlocked(blocked: boolean): void;
  detach(): void;
}

/** A controller that isn't on this computer (friend.ts): it plays as controller 2, the local ones after it move up. */
export interface RemotePad {
  /** null: nobody there. */
  state(): PadState | null;
  rumble(strong: number, weak: number): void;
}

function vibrate(g: Gamepad | null | undefined, strong: number, weak: number) {
  const act = g?.vibrationActuator as (GamepadHapticActuator & { playEffect?: Function }) | undefined;
  if (act?.playEffect && (strong || weak))
    act.playEffect('dual-rumble', { duration: 100, strongMagnitude: strong / 65535, weakMagnitude: weak / 65535 }).catch(() => {});
}

/** One player's buttons without a game here (guest.ts): the first gamepad and the keyboard, every frame and at every key. */
export function attachPad(send: (p: PadState) => void): { rumble(strong: number, weak: number): void } {
  const bindings = loadBindings(), padBindings = loadPadBindings(), keys = new Set<string>(), handled = keyboardKeys(bindings);
  const gamepad = () => (navigator.getGamepads?.() ?? []).find(g => g?.connected);
  const now = () => {
    const g = gamepad();
    send(addKeyboard(g ? gamepadState(g, padBindings) : [1, 0, 0, 0, 0, 0, 0, 0], keys, bindings));
  };
  window.addEventListener('keydown', e => { if (handled(e.code)) { e.preventDefault(); if (!e.repeat) { keys.add(e.code); now(); } } });
  window.addEventListener('keyup', e => { if (keys.delete(e.code)) now(); });
  window.addEventListener('blur', () => { keys.clear(); now(); });
  const frame = () => { now(); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  return { rumble: (strong, weak) => vibrate(gamepad(), strong, weak) };
}

export function attachInput(memory: WebAssembly.Memory, block: number, log: (s: string) => void, remote?: RemotePad): GameInput {
  const bindings = loadBindings();
  const padBindings = loadPadBindings();
  const keyboardAsPlayer2 = keyboardPlayer() === 2;
  let paused = false, blocked = false;
  const keys = new Set<string>();
  const handled = keyboardKeys(bindings);
  // (blocked: the keys are the page's, as Esc for online co-op's menu over the level)
  const down = (e: KeyboardEvent) => { if (!paused && !blocked && handled(e.code)) { keys.add(e.code); e.preventDefault(); } };
  const up = (e: KeyboardEvent) => { keys.delete(e.code); };
  const blur = () => keys.clear();
  // the page hidden (another tab, minimized): the game holds between two frames (runtime/stubs.cpp)
  // (or the in-game options panel open)
  const hold = () => {
    const i32 = new Int32Array(memory.buffer as unknown as ArrayBuffer, block, (HIDDEN_AT >> 2) + 1);
    Atomics.store(i32, HIDDEN_AT >> 2, document.hidden || paused ? 1 : 0);
    if (document.hidden || paused) keys.clear();
  };
  const visibility = () => {
    hold();
    log(`[input] page ${document.hidden ? 'hidden: game paused' : 'visible: game running'}`);
  };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  window.addEventListener('blur', blur);
  let seen = new Set<string>();
  let running = true;


  const frame = () => {
    if (!running) return;
    const buf = memory.buffer as unknown as ArrayBuffer;
    const i32 = new Int32Array(buf, block, (HIDDEN_AT >> 2) + 1), dv = new DataView(buf, block + PADS_AT, 4 * PAD_BYTES);
    if (i32[0] !== MAGIC) { log('[input] the input block has a wrong magic'); running = false; return; }
    const pads = (navigator.getGamepads?.() ?? []).filter((g): g is Gamepad => !!g && g.connected);
    const names = new Set(pads.map(g => g.id));
    for (const n of names) if (!seen.has(n)) log(`[input] gamepad connected: ${n}`);
    seen = names;

    // The pads are made first and written in one go: the game's reads wait while the block is odd (a read that
    // met it odd for too long took the controller for unplugged, runtime/web_input.cpp ReadPad).
    const out: PadState[] = [];
    const rumble: (Gamepad | undefined)[] = [];
    // controller p's gamepad, and whether the keyboard drives it (the header: local co-op)
    const kbSecond = keyboardAsPlayer2 && pads.length > 0;
    for (let p = 0; p < 4; p++) {
      const g = !kbSecond ? pads[p] : p === 0 ? pads[0] : p === 1 ? undefined : pads[p - 1];
      const keyboard = kbSecond ? p === 1 : p === 0;
      let pad: PadState = g ? [1, 0, 0, 0, 0, 0, 0, 0] : NO_PAD;
      if (g && !paused && !blocked) pad = gamepadState(g, padBindings);
      if (keyboard) pad = !paused && !blocked ? addKeyboard(pad, keys, bindings) : [1, pad[1], pad[2], pad[3], pad[4], pad[5], pad[6], pad[7]];
      out.push(pad);
      rumble.push(g);
    }
    const far = remote?.state() ?? null;
    if (far) {
      out.splice(1, 0, paused || blocked ? [1, 0, 0, 0, 0, 0, 0, 0] : far);
      rumble.splice(1, 0, undefined);
    }
    Atomics.add(i32, 1, 1);   // odd: writing
    for (let p = 0; p < 4; p++) {
      const o = p * PAD_BYTES, [connected, buttons, lt, rt, lx, ly, rx, ry] = out[p];
      dv.setUint32(o, connected, true);
      dv.setUint16(o + 4, buttons, true);
      dv.setUint8(o + 6, lt); dv.setUint8(o + 7, rt);
      dv.setInt16(o + 8, lx, true); dv.setInt16(o + 10, ly, true);
      dv.setInt16(o + 12, rx, true); dv.setInt16(o + 14, ry, true);
    }
    Atomics.add(i32, 1, 1);   // even: done
    // the game's rumble (XamInputSetState) to the gamepads
    for (let p = 0; p < 4; p++) {
      const o = p * PAD_BYTES, vl = dv.getUint16(o + 16, true), vr = dv.getUint16(o + 18, true);
      if (far && p === 1) { if (vl || vr) remote!.rumble(vl, vr); } else vibrate(rumble[p], vl, vr);
    }

    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  log('[input] keyboard and gamepads attached');
  return {
    setPaused(p: boolean) {
      if (p === paused) return;
      paused = p;
      hold();
      log(`[input] ${paused ? 'options panel open: game paused' : 'options panel closed: game running'}`);
    },
    setBlocked(b: boolean) {
      if (b === blocked) return;
      blocked = b;
      if (b) keys.clear();
      log(`[input] ${b ? 'buttons off for the game (waiting for the co-op host, or the co-op menu)' : 'buttons back on for the game'}`);
    },
    detach() {
      running = false;
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
    },
  };
}
