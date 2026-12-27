// The page: starts the game's workers on one shared memory, attaches the WebGPU executor, the sound
// and the controllers when the game asks for them, and holds the start screen's settings.
import { Executor } from './gpu/executor';
import { Pipelines } from './gpu/pipelines';
import { attachInput } from './input';
import { setupControls } from './controls';
import { Friend } from './friend';
import type { Room } from './room';
import { cacheState, fmtBytes, loadTree } from './host/gamecache';
import type { FromDownload, ToDownload } from './host/download-worker';
import { exportSaves, importSaves } from './saves';
import { C_INTS, C_POOL, C_TID, FD_MAX, FD_SZ, INITIAL_PAGES, MAX_PAGES, POOL, S_MAIN, type BootConfig, type ToPage } from './host/proto';
import { IO_REPLY_BYTES, LOG_FILE } from './host/io-proto';
import { CLOCK_BYTES } from './host/clock';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const q = new URLSearchParams(location.search);
const startEl = $('start'), stageEl = $('stage'), statusEl = $('status'), fpsEl = $('fps');
const canvas = $<HTMLCanvasElement>('canvas'), play = $<HTMLButtonElement>('play');

// ---- log: the console, and the last lines for "Save log" ----
const lines: string[] = [];
(window as unknown as { gameLog: string[] }).gameLog = lines;   // for the browser's console
function log(s: string) {
  console.log(s);
  lines.push(s);
  if (lines.length > 20000) lines.splice(0, 5000);
  unkept.push(s);
}
// The game's log is kept in the browser's storage as it grows (host/io-worker.ts): the start screen, where
// "Save log" is, comes back only by reloading the page, which empties `lines`.
const unkept: string[] = [];
const lastLog: Promise<string> = (async () => {
  const f = await (await (await navigator.storage.getDirectory()).getFileHandle(LOG_FILE)).getFile();
  return `${new Date(f.lastModified).toLocaleString()}\n${await f.text()}`;
})().catch(() => '');
function keepLog(io: Worker) {
  const send = () => { if (unkept.length) io.postMessage({ t: 'log', text: `${unkept.splice(0).join('\n')}\n` }); };
  send();
  setInterval(send, 2000);
  window.addEventListener('pagehide', send);
}
const status = (s: string) => { statusEl.textContent = s; };
function fail(s: string) {
  log(`[page] ${s}`);
  status(s);
  statusEl.classList.add('error');
}
function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
async function saveLog() {
  const adapter = await navigator.gpu?.requestAdapter().catch(() => null), last = await lastLog;
  const about = [`FIFA Street (web), ${new Date().toLocaleString()}`, navigator.userAgent,
    `GPU: ${adapter ? [adapter.info.vendor, adapter.info.architecture, adapter.info.description].filter(Boolean).join(' ') : 'no WebGPU'}`,
    `Screen ${screen.width}x${screen.height} at ${devicePixelRatio}, ${navigator.hardwareConcurrency} processors`,
    `Resolution ${resolution.value}, antialiasing ${aa.value}, language ${language.value}`];
  const parts = [about.join('\n')];
  if (last) parts.push(`==== The game before this page was opened, until ${last}`);
  parts.push(`==== This page\n${lines.join('\n') || '(the game has not been started)'}`);
  download(new Blob([parts.join('\n\n')], { type: 'text/plain' }), 'fifastreet-web.log');
}
$('saveLog').onclick = () => void saveLog();
// F8 while playing
window.addEventListener('keydown', e => { if (e.code === 'F8' && !e.repeat) { e.preventDefault(); void saveLog(); } });

// ---- settings, remembered in this browser ----
const stored = (key: string) => { try { return localStorage.getItem(`fifastreet-${key}`); } catch { return null; } };
const store = (key: string, v: string) => { try { localStorage.setItem(`fifastreet-${key}`, v); } catch { /* no storage */ } };
function rememberSelect(id: string): HTMLSelectElement {
  const el = $<HTMLSelectElement>(id), v = stored(id);
  if (v !== null && [...el.options].some(o => o.value === v)) el.value = v;
  el.onchange = () => store(id, el.value);
  return el;
}
const language = rememberSelect('language'), resolution = rememberSelect('resolution'), aa = rememberSelect('aa');
const showFps = $<HTMLInputElement>('showFps');
showFps.checked = stored('showFps') === '1';
showFps.onchange = () => store('showFps', showFps.checked ? '1' : '0');

// ---- WebGPU ----
async function gpu(): Promise<{ device: GPUDevice; pipelines: Pipelines }> {
  if (!navigator.gpu) throw new Error('This browser has no WebGPU. Use a recent Chrome or Edge.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter: the GPU is blocked or not supported.');
  // float32-filterable: the game samples 32-bit float textures through filtering samplers
  const wanted: GPUFeatureName[] = ['texture-compression-bc', 'depth32float-stencil8', 'depth-clip-control', 'float32-filterable',
    'texture-formats-tier1' as GPUFeatureName];
  const L = adapter.limits;
  const device = await adapter.requestDevice({ requiredFeatures: wanted.filter(f => adapter.features.has(f)), requiredLimits: {
    maxStorageBufferBindingSize: L.maxStorageBufferBindingSize, maxBufferSize: L.maxBufferSize,
    maxInterStageShaderVariables: L.maxInterStageShaderVariables, maxSampledTexturesPerShaderStage: L.maxSampledTexturesPerShaderStage,
    maxSamplersPerShaderStage: L.maxSamplersPerShaderStage, maxBindingsPerBindGroup: L.maxBindingsPerBindGroup,
  } });
  const pipelines = new Pipelines(device, log, q.get('offscreen') === '1');
  (window as unknown as { gamePipelines: Pipelines }).gamePipelines = pipelines;   // for the browser's console
  void device.lost.then(info => {
    pipelines.stop();
    if (starting) fail(`The GPU was lost: ${info.message}`);
    else early = null;
  });
  void pipelines.prepare();
  return { device, pipelines };
}
/** Opened with the page, so that the pipelines compile while the player is on the start screen. */
let early: ReturnType<typeof gpu> | null = navigator.gpu ? gpu() : null, starting = false;
early?.catch(() => { early = null; });

// ---- the game ----
/** The module, kept in this browser until the server has another: too large for the browser's own cache. */
async function gameModule(): Promise<Response> {
  const url = '/fifastreet.wasm', tag = (await fetch(url, { method: 'HEAD' })).headers.get('ETag');
  const cache = await caches.open('module').catch(() => null);
  const kept = await cache?.match(url);
  if (kept && tag && kept.headers.get('ETag') === tag) return kept;
  await cache?.delete(url);
  const got = await fetch(url, { cache: 'no-store' });
  if (!got.ok) throw new Error(`The game module did not load (HTTP ${got.status}).`);
  // the copy is written while this one compiles; without room for it, the next start downloads again
  void cache?.put(url, got.clone()).catch(e => log(`[page] module not kept: ${String(e)}`));
  return got;
}

async function start(audio: AudioContext) {
  if (!crossOriginIsolated) throw new Error('The page must be served by tools/serve.mjs (cross-origin isolation is missing).');
  status('Loading the game (the first time takes longer)...');
  const sound = audio.createMediaStreamDestination();   // the friend's copy of the sound
  const { device, pipelines } = await (early ?? gpu());
  starting = true;
  const context = canvas.getContext('webgpu') as GPUCanvasContext;
  const [mod, tree] = await Promise.all([WebAssembly.compileStreaming(gameModule()), loadTree()]);
  const memory = new WebAssembly.Memory({ initial: INITIAL_PAGES, maximum: MAX_PAGES, shared: true });
  const ctlBuf = new SharedArrayBuffer(C_INTS * 4), fdt = new SharedArrayBuffer(FD_MAX * FD_SZ);
  const ctl = new Int32Array(ctlBuf);
  ctl[C_TID] = 1;
  // The game's own limiter waits, at full speed, for 1/60 s since the last frame in a match (late by a little every
  // time, so out of step with the vblank: 57 fps) and for 1/40 s in cutscenes, goals and replays. The vblank paces it
  // at 60 already (native_libc_hooks.cpp).
  const env: Record<string, string> = { FIFA_RESOLUTION: resolution.value, FIFA_AA: aa.value, REX_FRAME_LIMITER_MIN_HZ: '100' };
  for (const kv of q.getAll('env')) { const [k, ...v] = kv.split('='); env[k] = v.join('='); }
  const cfg: BootConfig = { args: ['fifastreet', `--user_language=${language.value}`, ...q.getAll('arg')], env };

  await navigator.storage.persist?.().catch(() => false);
  const io = new Worker(new URL('./host/io-worker.js', import.meta.url), { type: 'module', name: 'io' });
  await new Promise<void>((resolve, reject) => {
    io.onerror = e => reject(new Error(`I/O worker: ${e.message}`));
    io.onmessage = () => resolve();
    io.postMessage({ t: 'init', memory });
  });
  keepLog(io);

  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  for (const measure of [false, true]) {
    const clockWorker = new Worker(new URL('./host/clock-worker.js', import.meta.url), { type: 'module', name: measure ? 'clock measure' : 'clock' });
    clockWorker.onmessage = (ev: MessageEvent<string>) => log(ev.data);
    clockWorker.postMessage({ shared: clock, measure });
  }

  let ready = 0, executor: Executor | null = null;
  const t0 = performance.now();
  await new Promise<void>((resolve, reject) => {
    const onMessage = (m: ToPage) => {
      switch (m.t) {
        case 'ready': if (++ready === POOL) resolve(); break;
        case 'log': log(m.line); break;
        case 'gpu':
          try {
            executor = new Executor({ device, pipelines, context, canvas, memory, ctlPtr: m.ctl, log });
            followCanvasSize(executor);
            friend.start(canvas, sound.stream);
            countFps(() => executor?.framesPresented ?? 0);
          } catch (e) { fail(String(e)); }
          break;
        case 'flush': executor?.flush(); break;
        case 'input': attachInput(memory, m.block, log, friend); break;
        case 'audio': (window as unknown as { gameAudio: number }).gameAudio = m.ring; playSound(audio, sound, memory, m.ring).catch(e => log(`[audio] no sound: ${String(e)}`)); break;
        case 'trap': fail(`The game stopped (thread ${m.tid}): ${m.message}`); log(m.stack); executor?.stop(); break;
        case 'exit': fail(`The game ended (${m.code}). Reload the page to start again.`); executor?.stop(); break;
      }
    };
    for (let slot = 0; slot < POOL; slot++) {
      const worker = new Worker(new URL('./host/worker.js', import.meta.url), { type: 'module', name: `game ${slot}` });
      worker.onerror = e => reject(new Error(`worker ${slot}: ${e.message}`));
      worker.onmessage = (ev: MessageEvent<ToPage>) => onMessage(ev.data);
      const channel = new MessageChannel();
      io.postMessage({ t: 'port', port: channel.port2 }, [channel.port2]);
      worker.postMessage({ mod, memory, ctl: ctlBuf, fdt, slot, cfg, tree, ioPort: channel.port1, ioReply: new SharedArrayBuffer(IO_REPLY_BYTES), clock },
        [channel.port1]);
    }
  });
  // The game sleeps for a millisecond or two all the time. Chrome on Windows rounds such waits up to
  // the system's 15.6 ms tick unless some timer of the page is due sooner: these always are.
  new Worker(URL.createObjectURL(new Blob(['const f = () => setTimeout(f, 4); for (let k = 0; k < 8; k++) setTimeout(f, k / 2);'], { type: 'text/javascript' })));
  log(`[page] ${POOL} workers ready in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  startEl.hidden = true;
  stageEl.hidden = false;
  status('');
  // every pool slot is parked: slot 0 runs the process entry
  Atomics.store(ctl, C_POOL, S_MAIN);
  Atomics.notify(ctl, C_POOL);
}

async function playSound(audio: AudioContext, copy: AudioNode, memory: WebAssembly.Memory, ring: number) {
  await audio.audioWorklet.addModule(new URL('./audio-worklet.js', import.meta.url));
  const node = new AudioWorkletNode(audio, 'game-audio', { numberOfInputs: 0, outputChannelCount: [2],
    processorOptions: { buffer: memory.buffer, ring } });
  node.connect(audio.destination);
  node.connect(copy);
  await audio.resume();
  log(`[audio] playing at ${audio.sampleRate} Hz`);
}

function countFps(frames: () => number) {
  fpsEl.hidden = !showFps.checked;
  let last = frames();
  setInterval(() => { const n = frames(); fpsEl.textContent = `${n - last} fps`; last = n; }, 1000);
}

/** The canvas at the page's size in pixels, at most 4K worth of them. */
function followCanvasSize(executor: Executor) {
  const MAX = 3840 * 2160;
  new ResizeObserver(entries => {
    const e = entries[entries.length - 1], box = e.devicePixelContentBoxSize?.[0];
    const w = box?.inlineSize ?? e.contentRect.width * devicePixelRatio, h = box?.blockSize ?? e.contentRect.height * devicePixelRatio;
    const scale = Math.min(1, Math.sqrt(MAX / Math.max(1, w * h)));
    executor.resize(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
  }).observe(canvas);
}

play.onclick = () => {
  play.disabled = true;
  for (const b of startEl.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button, select')) b.disabled = true;
  statusEl.classList.remove('error');
  // created in the click: browsers only let a page start sound from a user gesture
  start(new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })).catch(e => {
    fail(String((e as Error)?.message ?? e));
    for (const b of startEl.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button, select')) b.disabled = false;
  });
};

// ---- full screen: F, or a double-click ----
function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void stageEl.requestFullscreen({ navigationUI: 'hide' }).then(() =>
    // Esc is the game's Start button: kept for the game while in full screen
    (navigator as unknown as { keyboard?: { lock(k: string[]): Promise<void> } }).keyboard?.lock(['Escape'])).catch(() => {});
}
window.addEventListener('keydown', e => {
  if (e.code === 'KeyF' && !e.repeat && !stageEl.hidden) { e.preventDefault(); toggleFullscreen(); }
});
stageEl.addEventListener('dblclick', toggleFullscreen);

setupControls();

// ---- the game's files in this browser (host/download-worker.ts); on this computer's own server they already are here ----
const dataText = $('dataText'), dataBar = $<HTMLProgressElement>('dataBar'), downloadBtn = $<HTMLButtonElement>('download');
let downloader: Worker | null = null;
async function showData(problem = '') {
  const { have, total } = await cacheState();
  downloadBtn.hidden = have >= total;
  downloadBtn.textContent = have ? 'Resume download' : 'Download game data';
  dataText.textContent = problem || (have >= total ? `Game data downloaded (${fmtBytes(total)}).`
    : have ? `${fmtBytes(have)} of ${fmtBytes(total)} downloaded.`
    : `Download the game data (${fmtBytes(total)}) once, or every load waits for the server.`);
}
downloadBtn.onclick = async () => {
  const tell = (m: ToDownload) => downloader?.postMessage(m);
  if (downloader) return tell({ t: 'stop' });
  await navigator.storage.persist?.().catch(() => false);
  const [{ have, total }, room] = await Promise.all([cacheState(), navigator.storage.estimate()]);
  const free = (room.quota ?? Infinity) - (room.usage ?? 0);
  if (free < total - have) return void showData(`Not enough room in the browser's storage: ${fmtBytes(total - have)} needed, ${fmtBytes(Math.max(0, free))} free.`);
  downloader = new Worker(new URL('./host/download-worker.js', import.meta.url), { type: 'module', name: 'download' });
  play.disabled = true;
  dataBar.hidden = false;
  downloadBtn.textContent = 'Stop';
  const finish = (problem?: string) => {
    downloader?.terminate();
    downloader = null;
    play.disabled = false;
    dataBar.hidden = true;
    void showData(problem);
  };
  downloader.onmessage = (ev: MessageEvent<FromDownload>) => {
    const m = ev.data;
    if (m.t === 'progress') {
      dataBar.max = m.total;
      dataBar.value = m.have;
      dataText.textContent = `Downloading: ${fmtBytes(m.have)} of ${fmtBytes(m.total)}`;
    } else finish(m.t === 'error' ? `The download stopped: ${m.msg}` : undefined);
  };
  tell({ t: 'start' });
};
if (!['localhost', '127.0.0.1'].includes(location.hostname)) {
  $('data').hidden = false;
  showData().catch(e => { dataText.textContent = String((e as Error)?.message ?? e); });
}

// ---- a friend over the network (friend.ts): the room stays the same when this page is reloaded ----
let hushed = 0;
const friend = new Friend(s => {
  log(`[friend] ${s}`);
  status(s);
  clearTimeout(hushed);
  hushed = window.setTimeout(() => { if (statusEl.textContent === s) status(''); }, 6000);
}, log, () => showInvite(false));
const friendDlg = $<HTMLDialogElement>('friendDlg'), friendForm = $<HTMLFormElement>('friendForm'), friendError = $('friendError');
const invite = $<HTMLInputElement>('invite');
function showInvite(open: boolean) {
  $('invited').hidden = !open;
  $('openRoom').hidden = open;
  $('copyInvite').textContent = 'Copy';
}
async function openRoom() {
  let old: Partial<Room> = {};
  try { old = JSON.parse(sessionStorage.getItem('fifastreet-room') ?? '{}') as Partial<Room>; } catch { /* a new room */ }
  const { room, key } = await friend.open(old);
  sessionStorage.setItem('fifastreet-room', JSON.stringify({ room, key }));
  invite.value = `${location.origin}/join#${room}`;
  showInvite(true);
}
friendForm.onsubmit = e => {
  e.preventDefault();
  if (!$('invited').hidden) return;   // Enter with the link already there
  friendError.textContent = '';
  openRoom().catch(err => { friendError.textContent = (err as Error).message; });
};
$('friend').onclick = () => friendDlg.showModal();
$('friendClose').onclick = () => friendDlg.close();
$('copyInvite').onclick = () => {
  invite.select();
  navigator.clipboard.writeText(invite.value).then(() => { $('copyInvite').textContent = 'Copied'; }, () => {});
};
// only on a server that has rooms (deploy/)
fetch('/api/rooms').then(r => { $('friend').hidden = !r.ok; }, () => {});
// reloaded with a room open: back in it, so that the friend's page finds the game again
if (sessionStorage.getItem('fifastreet-room')) openRoom().catch(e => log(`[friend] ${(e as Error).message}`));

// ---- saves ----
$('exportSaves').onclick = async () => {
  const r = await exportSaves().catch(e => { fail(String(e)); return null; });
  if (r) download(r.blob, 'fifastreet-saves.zip');
  else status('There are no saves in this browser yet.');
};
const picker = $<HTMLInputElement>('importFile');
$('importSaves').onclick = () => picker.click();
picker.onchange = async () => {
  const f = picker.files?.[0];
  picker.value = '';
  if (!f) return;
  try { status(`${await importSaves(f)} save files imported.`); } catch (e) { fail(`Import failed: ${String((e as Error)?.message ?? e)}`); }
};

if (!navigator.gpu) fail('This browser has no WebGPU. Use a recent Chrome or Edge.');
