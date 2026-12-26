// The page: starts the game's workers on one shared memory, attaches the WebGPU executor, the sound
// and the controllers when the game asks for them, and holds the start screen's settings.
import { Executor } from './gpu/executor';
import { ACTIONS, DEFAULT_BINDINGS, attachInput, keyName, keyboardPlayer, loadBindings, saveBindings, setKeyboardPlayer,
  RESERVED_KEYS, type Action } from './input';
import { exportSaves, importSaves } from './saves';
import { C_INTS, C_POOL, C_TID, FD_MAX, FD_SZ, INITIAL_PAGES, MAX_PAGES, POOL, S_MAIN, type BootConfig, type ToPage } from './host/proto';
import { IO_REPLY_BYTES } from './host/io-proto';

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
$('saveLog').onclick = () => download(new Blob([lines.join('\n')], { type: 'text/plain' }), 'fifastreet-web.log');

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
async function gpu(): Promise<GPUDevice> {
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
  void device.lost.then(info => fail(`The GPU was lost: ${info.message}`));
  return device;
}

// ---- the game ----
async function start(audio: AudioContext) {
  if (!crossOriginIsolated) throw new Error('The page must be served by tools/serve.mjs (cross-origin isolation is missing).');
  status('Loading the game (the first time takes longer)...');
  const device = await gpu();
  const context = canvas.getContext('webgpu') as GPUCanvasContext;
  const mod = await WebAssembly.compileStreaming(fetch('/fifastreet.wasm'));
  const memory = new WebAssembly.Memory({ initial: INITIAL_PAGES, maximum: MAX_PAGES, shared: true });
  const ctlBuf = new SharedArrayBuffer(C_INTS * 4), fdt = new SharedArrayBuffer(FD_MAX * FD_SZ);
  const ctl = new Int32Array(ctlBuf);
  ctl[C_TID] = 1;
  const env: Record<string, string> = { FIFA_RESOLUTION: resolution.value, FIFA_AA: aa.value };
  for (const kv of q.getAll('env')) { const [k, ...v] = kv.split('='); env[k] = v.join('='); }
  const cfg: BootConfig = { args: ['fifastreet', `--user_language=${language.value}`, ...q.getAll('arg')], env };

  await navigator.storage.persist?.().catch(() => false);
  const io = new Worker(new URL('./host/io-worker.js', import.meta.url), { type: 'module', name: 'io' });
  await new Promise<void>((resolve, reject) => {
    io.onerror = e => reject(new Error(`I/O worker: ${e.message}`));
    io.onmessage = () => resolve();
    io.postMessage({ t: 'init', memory });
  });

  let ready = 0, executor: Executor | null = null;
  const t0 = performance.now();
  await new Promise<void>((resolve, reject) => {
    const onMessage = (m: ToPage) => {
      switch (m.t) {
        case 'ready': if (++ready === POOL) resolve(); break;
        case 'log': log(m.line); break;
        case 'gpu':
          try {
            executor = new Executor({ device, context, canvas, memory, ctlPtr: m.ctl, log });
            followCanvasSize(executor);
            countFps(() => executor?.framesPresented ?? 0);
          } catch (e) { fail(String(e)); }
          break;
        case 'input': attachInput(memory, m.block, log); break;
        case 'audio': (window as unknown as { gameAudio: number }).gameAudio = m.ring; playSound(audio, memory, m.ring).catch(e => log(`[audio] no sound: ${String(e)}`)); break;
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
      worker.postMessage({ mod, memory, ctl: ctlBuf, fdt, slot, cfg, ioPort: channel.port1, ioReply: new SharedArrayBuffer(IO_REPLY_BYTES) },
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

async function playSound(audio: AudioContext, memory: WebAssembly.Memory, ring: number) {
  await audio.audioWorklet.addModule(new URL('./audio-worklet.js', import.meta.url));
  new AudioWorkletNode(audio, 'game-audio', { numberOfInputs: 0, outputChannelCount: [2],
    processorOptions: { buffer: memory.buffer, ring } }).connect(audio.destination);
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

// ---- controls ----
const dialog = $<HTMLDialogElement>('controlsDlg'), table = $('keytable'), player2 = $<HTMLInputElement>('keyboardP2');
let bindings = loadBindings();
let waiting: Action | null = null;
function drawControls() {
  table.replaceChildren(...ACTIONS.flatMap(([action, label]) => {
    const name = document.createElement('span'), button = document.createElement('button');
    name.textContent = label;
    button.className = waiting === action ? 'secondary waiting' : 'secondary';
    button.textContent = waiting === action ? 'Press a key' : keyName(bindings[action]);
    button.setAttribute('aria-label', `${label}: ${button.textContent}`);
    button.onclick = () => { waiting = action; drawControls(); };
    return [name, button];
  }));
}
dialog.addEventListener('keydown', e => {
  if (!waiting) return;
  e.preventDefault();
  if (RESERVED_KEYS.has(e.code)) return;
  for (const [other] of ACTIONS) if (other !== waiting && bindings[other] === e.code) bindings[other] = bindings[waiting];
  bindings[waiting] = e.code;
  waiting = null;
  saveBindings(bindings);
  drawControls();
});
player2.checked = keyboardPlayer() === 2;
player2.onchange = () => setKeyboardPlayer(player2.checked ? 2 : 1);
$('controls').onclick = () => { waiting = null; drawControls(); dialog.showModal(); };
$('controlsReset').onclick = () => { bindings = { ...DEFAULT_BINDINGS }; saveBindings(bindings); waiting = null; drawControls(); };
$('controlsClose').onclick = () => dialog.close();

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
