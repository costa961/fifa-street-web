// The page <-> game-thread worker contract (worker.ts), the same layout as tools/run-node.mjs.

/** Guest threads plus guest fibers (a fiber is a thread). */
export const POOL = 96;
/** ctl (Int32Array): [0] next tid, [1] exit flag, [2] exit code, [3] unused, then 4 per pool slot: state, tid, arg */
export const C_TID = 0, C_EXIT = 1, C_CODE = 2, C_POOL = 4;
export const C_INTS = C_POOL + 4 * POOL;
export const S_NONE = 0, S_CLAIM = 1, S_RUN = 2, S_IDLE = 3, S_MAIN = 4;
/** fd table: FD_MAX entries of FD_SZ bytes: i32 kind, i32 unused, f64 position, i32 append, path (UTF-8, NUL ended) */
export const FD_MAX = 1024, FD_SZ = 1024, FD_PATH = 24;
export const K_FREE = 0, K_FILE = 1, K_DIR = 2, K_BUSY = -1;
/** WASI preopens, fds 3 and 4: the server's roots (tools/serve.mjs) */
export const PREOPENS = ['game', 'userdata'];
/** Linear memory: 512 MB at start (the runtime's part), up to 4 GB (guest address == linear address). */
export const INITIAL_PAGES = 8192, MAX_PAGES = 65536;

export interface BootConfig { args: string[]; env: Record<string, string>; }

import type { GameTree } from './gamecache';
export interface WorkerInit {
  mod: WebAssembly.Module;
  memory: WebAssembly.Memory;
  ctl: SharedArrayBuffer;
  fdt: SharedArrayBuffer;
  slot: number;
  cfg: BootConfig;
  tree: GameTree;
  /** the I/O worker (io-worker.ts): this worker's port to it and its reply block */
  ioPort: MessagePort;
  ioReply: SharedArrayBuffer;
  /** the short sleeps' exact clock (clock.ts) */
  clock: SharedArrayBuffer;
}

export type ToPage =
  | { t: 'ready'; slot: number }
  | { t: 'log'; line: string; tid: number }
  | { t: 'gpu'; ctl: number }
  | { t: 'flush' }
  | { t: 'input'; block: number }
  | { t: 'audio'; ring: number }
  | { t: 'trap'; tid: number; message: string; stack: string }
  | { t: 'exit'; code: number };
