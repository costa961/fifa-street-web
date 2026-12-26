// The game files in the browser's storage (OPFS "game/"), downloaded once from the local server
// (download-worker.ts) and then read by the game-thread workers without the network (fs.ts).
// "game/.complete.json" lists the
// files fully written, with the size and mtime the server gave them: a file changed on the server
// is downloaded again.

export const CACHE_DIR = 'game';
export const COMPLETE = '.complete.json';
export const MANIFEST_URL = '/fs-manifest';

export interface GameFile { p: string; s: number; m: number }

/** Below this a file is loaded into memory at every start (loadTree): no open handle for it in every worker. */
const SMALL = 1 << 20;

/** What the game reads: everything but the console's own update and the small files. */
const used = (f: GameFile) => !/^(\$SystemUpdate\/|nxeart$)/i.test(f.p);
export const wantedFiles = (files: GameFile[]) => files.filter(f => f.s >= SMALL && used(f));

/** The game folder as every worker gets it at the start, so that looking for a file never waits for the server:
 *  all its names, and the small files' bytes, in `files`' order (`at`: where in `small`). */
export interface GameTree { files: (GameFile & { at?: number })[]; small: SharedArrayBuffer }
export async function loadTree(): Promise<GameTree> {
  const r = await fetch(MANIFEST_URL, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`the list of game files did not load (HTTP ${r.status})`);
  const { files } = await r.json() as { files: GameTree['files'] };
  let size = 0;
  for (const f of files) if (f.s < SMALL && used(f)) { f.at = size; size += f.s; }
  const small = new SharedArrayBuffer(size), bytes = new Uint8Array(small);
  await Promise.all(files.filter(f => f.at !== undefined).map(async f => {
    const res = await fetch(gameUrl(f.p));
    const data = new Uint8Array(await res.arrayBuffer());
    if (!res.ok || data.length !== f.s) throw new Error(`${f.p} did not load (HTTP ${res.status})`);
    bytes.set(data, f.at);
  }));
  return { files, small };
}

export const gameUrl = (p: string) => `/fs/game/${p.split('/').map(encodeURIComponent).join('/')}`;

/** OPFS's file name for a game path (one flat folder: "/" -> "__") */
export const cacheName = (p: string) => p.toLowerCase().replace(/\//g, '__');

export async function cacheDir(): Promise<FileSystemDirectoryHandle> {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(CACHE_DIR, { create: true });
}

export async function readComplete(dir: FileSystemDirectoryHandle): Promise<Record<string, GameFile>> {
  try {
    const text = await (await (await dir.getFileHandle(COMPLETE)).getFile()).text();
    return JSON.parse(text) as Record<string, GameFile>;
  } catch {
    return {};
  }
}

export async function writeComplete(dir: FileSystemDirectoryHandle, complete: Record<string, GameFile>): Promise<void> {
  const h = await (await dir.getFileHandle(COMPLETE, { create: true })).createWritable();
  await h.write(JSON.stringify(complete));
  await h.close();
}

export function fmtBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)} MB`;
  return `${(n / 1e3).toFixed(0)} KB`;
}

/** What is downloaded of what the server has: bytes, and whether all of it is. */
export async function cacheState(): Promise<{ have: number; total: number; files: GameFile[] }> {
  const r = await fetch(MANIFEST_URL, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`the list of game files did not load (HTTP ${r.status})`);
  const files = wantedFiles(((await r.json()) as { files: GameFile[] }).files);
  const complete = await readComplete(await cacheDir());
  let have = 0, total = 0;
  for (const f of files) {
    total += f.s;
    const c = complete[cacheName(f.p)];
    if (c && c.s === f.s && c.m === f.m) have += f.s;
  }
  return { have, total, files };
}
