// The draw pipelines, compiled ahead of use. The browser compiles a pipeline the first time it is made, 0.1 to
// 0.5 s each, and with createRenderPipeline everything else of the GPU waits: a match's first frame needs
// some 15 at once and stopped the picture for seconds. So what a game needs is remembered in this browser, and
// compiled in the background from the start screen on; the server may have a list too (/pipelines.json,
// ../../tools/serve.mjs), for the first game. A pipeline that is in neither is compiled in the background as well: the
// executor leaves that object out of the scene until then, or holds the frames that can't do without it (canMiss).
import { formatOf, renderTargetFormatOf } from './formats';

export type TexDim = '2d' | '3d' | 'cube';
export interface ShaderPart { module: GPUShaderModule; hash: string; name: string; textures: number[]; dims: Map<number, TexDim>; outputs: number[]; }
/** WgDrawPipeline (webgpu_proto.h) from colorFormats to depthClip: what a pipeline is besides its shaders. */
export const STATE_WORDS = 18;
/** depthTested: against what is there already, not a clear. */
export interface DrawPipe { label: string; depthTested: boolean; pipeline: GPURenderPipeline | null; pending: Promise<void> | null; group1: GPUBindGroupLayout; textures: number[]; dims: Map<number, TexDim>; }

interface KeptShader { name: string; stage: number; code: string }
interface KeptPipe { vs: string; ps: string; state: number[]; age: number }   // age: starts since it was last used
export interface PipelineList { version: 1; shaders: Record<string, KeptShader>; pipes: KeptPipe[] }

const COMPARE: GPUCompareFunction[] = ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'];
const STENCIL_OP: GPUStencilOperation[] = ['keep', 'zero', 'replace', 'increment-clamp', 'decrement-clamp', 'invert', 'increment-wrap', 'decrement-wrap'];
const TOPOLOGY: GPUPrimitiveTopology[] = ['point-list', 'line-list', 'line-strip', 'triangle-list', 'triangle-strip'];
const CULL: GPUCullMode[] = ['none', 'front', 'back'];
const BLEND_OP: GPUBlendOperation[] = ['add', 'subtract', 'min', 'max', 'reverse-subtract'];

function blendFactor(f: number, alpha: boolean): GPUBlendFactor {
  switch (f) {
    case 0: return 'zero';
    case 1: return 'one';
    case 4: return alpha ? 'src-alpha' : 'src';
    case 5: return alpha ? 'one-minus-src-alpha' : 'one-minus-src';
    case 6: return 'src-alpha';
    case 7: return 'one-minus-src-alpha';
    case 8: return alpha ? 'dst-alpha' : 'dst';
    case 9: return alpha ? 'one-minus-dst-alpha' : 'one-minus-dst';
    case 10: return 'dst-alpha';
    case 11: return 'one-minus-dst-alpha';
    case 12: return 'constant';
    case 13: return 'one-minus-constant';
    case 14: return 'constant';
    case 15: return 'one-minus-constant';
    case 16: return alpha ? 'one' : 'src-alpha-saturated';
    default: return 'one';
  }
}

/** Two 32-bit FNV-like halves of a text: tells shaders apart, no more. */
function hashOf(s: string): string {
  let a = 0xdeadbeef ^ s.length, b = 0x41c6ce57 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

const CACHE = 'pipelines', URL_ = '/pipelines.json';
const FORGET_AFTER = 10;      // starts of the game without it (an older version's shaders)
const AT_ONCE = 6;            // compiled ahead at the same time: one the game waits for finds a free thread
const GIVE_UP_MS = 15000;     // an asynchronous compile that never settles (seen on headless SwiftShader)

export class Pipelines {
  readonly group0Layout: GPUBindGroupLayout;
  private features: Set<string>;
  private group1Layouts = new Map<string, GPUBindGroupLayout>();
  private shaders = new Map<string, ShaderPart>();
  private made = new Map<string, DrawPipe>();
  private used = new Map<string, KeptPipe>();        // by this game
  private kept: PipelineList = { version: 1, shaders: {}, pipes: [] };   // this browser's, as they were at the start
  private codes = new Map<string, KeptShader>();
  private emptyFs: GPUShaderModule | null = null;
  private saving = 0;
  private stopped = false;
  /** Compiled ahead, of those the game asked for, and those it had to wait for. */
  stats = { ahead: 0, waited: 0 };

  /** sync: compile in place, for a GPU whose asynchronous compiles never settle. */
  constructor(private dev: GPUDevice, private log: (s: string) => void, private sync: boolean) {
    this.features = new Set(dev.features);
    const both = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    this.group0Layout = dev.createBindGroupLayout({ label: 'draw group 0', entries: [
      { binding: 0, visibility: both, buffer: { type: 'uniform', hasDynamicOffset: true } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', hasDynamicOffset: true } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } },
      { binding: 3, visibility: both, buffer: { type: 'uniform', hasDynamicOffset: true } },
      { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ] });
  }

  stop() { this.stopped = true; }

  // ---- ahead of use ----
  /** Compiles what this browser's games used, then what the server's list adds. */
  async prepare() {
    if (this.sync) return;
    const t0 = performance.now();
    const read = async (r: Promise<Response | undefined>): Promise<PipelineList | null> => {
      try {
        const got = await r, list = got?.ok ? await got.json() as PipelineList : null;
        return list?.version === 1 ? list : null;
      } catch { return null; }
    };
    this.kept = await read(caches.open(CACHE).then(c => c.match(URL_))) ?? this.kept;
    const lists = [this.kept];
    const wanted = lists[0].pipes.map(p => [lists[0], p] as const);
    const server = await read(fetch(URL_));
    if (server) for (const p of server.pipes) wanted.push([server, p]);
    let next = 0, count = 0;
    const work = async () => {
      while (next < wanted.length && !this.stopped) {
        const [list, p] = wanted[next++], vs = list.shaders[p.vs], ps = p.ps ? list.shaders[p.ps] : null;
        if (!vs || (p.ps && !ps) || p.state.length !== STATE_WORDS) continue;
        try {
          const a = this.shader(vs.stage, vs.name, vs.code), b = ps ? this.shader(ps.stage, ps.name, ps.code) : null;
          if (this.made.has(this.key(a, b, p.state))) continue;
          count++;
          await this.make(a, b, p.state, true).pending;
        } catch { /* made when the game asks for it, and reported then */ }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    this.log(`[webgpu] ${count} pipelines prepared in ${((performance.now() - t0) / 1000).toFixed(1)} s (${lists[0].pipes.length} from earlier games, ${server?.pipes.length ?? 0} in the server's list)`);
  }

  /** What to compile ahead next time: this game's, and the earlier ones' that may still come. */
  list(): PipelineList {
    const out: PipelineList = { version: 1, shaders: {}, pipes: [...this.used.values()] };
    const keyOf = (p: KeptPipe) => `${p.vs}|${p.ps}|${p.state.join()}`, have = new Set(out.pipes.map(keyOf));
    for (const p of this.kept.pipes) if (p.age < FORGET_AFTER && !have.has(keyOf(p))) out.pipes.push({ ...p, age: p.age + 1 });
    for (const p of out.pipes) for (const h of [p.vs, p.ps]) {
      const s = h ? this.codes.get(h) ?? this.kept.shaders[h] : null;
      if (s) out.shaders[h] = s;
    }
    return out;
  }

  private save() {
    clearTimeout(this.saving);
    this.saving = window.setTimeout(() => {
      caches.open(CACHE).then(c => c.put(URL_, new Response(JSON.stringify(this.list()), { headers: { 'Content-Type': 'application/json' } })))
        .catch(e => this.log(`[webgpu] the list of pipelines was not kept: ${String(e)}`));
    }, 3000);
  }

  // ---- shaders ----
  /** A shader's module; the same text is the same module. */
  shader(stage: number, name: string, code: string): ShaderPart {
    const hash = `${stage}${hashOf(code)}`;
    let s = this.shaders.get(hash);
    if (s) return s;
    const dims = new Map([...code.matchAll(/@group\(1\)\s*@binding\((\d+)\)\s*var\s+\w+\s*:\s*texture_(2d|3d|cube)</g)].map(m => [Number(m[1]), m[2] as TexDim]));
    const outputs = stage === 1 ? [...code.matchAll(/@location\((\d+)\)\s*color/g)].map(m => Number(m[1])) : [];
    const module = this.dev.createShaderModule({ code, label: name });
    void module.getCompilationInfo().then(info => {
      const error = info.messages.find(m => m.type === 'error');
      if (error) this.log(`[webgpu] ${name}: ${error.lineNum}:${error.linePos} ${error.message}`);
    }, () => {});
    s = { module, hash, name, textures: [...dims.keys()], dims, outputs };
    this.shaders.set(hash, s);
    this.codes.set(hash, { name, stage, code });
    return s;
  }

  // ---- pipelines ----
  private key(vs: ShaderPart, ps: ShaderPart | null, state: number[]): string { return `${vs.hash}|${ps?.hash ?? ''}|${state.join()}`; }

  /** The pipeline the game asks for; `pending` until it can be used (its `pipeline` stays null if it can't be made). */
  get(vs: ShaderPart, ps: ShaderPart | null, state: number[], remember = true): DrawPipe {
    const key = this.key(vs, ps, state);
    let p = this.made.get(key);
    if (p && !p.pending) this.stats.ahead++;
    else this.stats.waited++;
    p ??= this.make(vs, ps, state, false);
    if (remember && !this.used.has(key)) {
      this.used.set(key, { vs: vs.hash, ps: ps?.hash ?? '', state, age: 0 });
      this.save();
    }
    return p;
  }

  private make(vs: ShaderPart, ps: ShaderPart | null, state: number[], ahead: boolean): DrawPipe {
    const textures = [...new Set([...vs.textures, ...(ps?.textures ?? [])])].sort((a, b) => a - b);
    const dims = new Map([...vs.dims, ...(ps?.dims ?? [])]);
    const label = `${vs.name} + ${ps?.name ?? 'depth only'}`;
    const depthControl = state[11], depthTested = !!(depthControl & 2) && ((depthControl >> 4) & 7) !== 7;
    const entry: DrawPipe = { label, depthTested, pipeline: null, pending: null, group1: this.group1Layout(textures, dims), textures, dims };
    this.made.set(this.key(vs, ps, state), entry);
    const failed = (e: unknown) => {
      // one made ahead is made again when the game asks for it
      if (ahead) this.made.delete(this.key(vs, ps, state));
      this.log(`[webgpu] pipeline ${label} failed, its draws are skipped: ${String((e as Error)?.message ?? e)}`);
    };
    const inPlace = (d: GPURenderPipelineDescriptor) => {
      // Used at once; if the error scope then says it is invalid it is dropped, so it can cost one frame at
      // most instead of invalidating every frame's command buffer.
      this.dev.pushErrorScope('validation');
      entry.pipeline = this.dev.createRenderPipeline(d);
      this.dev.popErrorScope().then(err => { if (err) { entry.pipeline = null; failed(err); } }, () => {});
    };
    try {
      const d = this.descriptor(vs, ps, state, entry.group1, label);
      if (!d) return entry;
      if (this.sync) { inPlace(d); return entry; }
      entry.pending = new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); entry.pending = null; resolve(); };
        const timer = window.setTimeout(() => {
          this.log(`[webgpu] pipeline ${label} still compiling after ${GIVE_UP_MS / 1000} s: made in place`);
          try { inPlace(d); } catch (e) { failed(e); }
          done();
        }, GIVE_UP_MS);
        this.dev.createRenderPipelineAsync(d).then(p => { if (entry.pending) { entry.pipeline = p; done(); } },
          e => { if (entry.pending) { failed(e); done(); } });
      });
    } catch (e) { failed(e); }
    return entry;
  }

  private group1Layout(textures: number[], dims: Map<number, TexDim>): GPUBindGroupLayout {
    const key = textures.map(n => `${n}:${dims.get(n)}`).join(',');
    let l = this.group1Layouts.get(key);
    if (!l) {
      const both = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
      const entries: GPUBindGroupLayoutEntry[] = [];
      for (const n of textures) {
        entries.push({ binding: n, visibility: both, texture: { sampleType: 'float', viewDimension: dims.get(n) ?? '2d' } });
        entries.push({ binding: 32 + n, visibility: both, sampler: { type: 'filtering' } });
      }
      l = this.dev.createBindGroupLayout({ entries, label: `group 1 [${key}]` });
      this.group1Layouts.set(key, l);
    }
    return l;
  }

  /** null: nothing to draw to (its draws are skipped). */
  private descriptor(vs: ShaderPart, ps: ShaderPart | null, state: number[], group1: GPUBindGroupLayout, label: string): GPURenderPipelineDescriptor | null {
    const [f0, f1, f2, f3, depthFormat, colorCount, b0, b1, b2, b3, colorMask, depthControl, stencilMasks, depthBias, slopeBits, cull, topology, depthClip] = state;
    const colorFormats = [f0, f1, f2, f3], blend = [b0, b1, b2, b3];
    const slopeBias = new Float32Array(new Uint32Array([slopeBits]).buffer)[0];
    const targets: (GPUColorTargetState | null)[] = [];
    for (let i = 0; i < colorCount; i++) {
      const fmt = colorFormats[i] ? renderTargetFormatOf(colorFormats[i], this.features) : null;
      if (!fmt) { targets.push(null); continue; }
      const c = blend[i];
      const cs = c & 0x1F, co = (c >> 5) & 7, cd = (c >> 8) & 0x1F, as = (c >> 16) & 0x1F, ao = (c >> 21) & 7, ad = (c >> 24) & 0x1F;
      const enabled = !(cs === 1 && cd === 0 && co === 0 && as === 1 && ad === 0 && ao === 0);
      const writes = ps?.outputs.includes(i) ?? false;
      targets.push({ format: fmt.format, writeMask: writes ? (colorMask >> (4 * i)) & 0xF : 0,
        blend: enabled ? { color: { srcFactor: blendFactor(cs, false), dstFactor: blendFactor(cd, false), operation: BLEND_OP[co] ?? 'add' },
          alpha: { srcFactor: blendFactor(as, true), dstFactor: blendFactor(ad, true), operation: BLEND_OP[ao] ?? 'add' } } : undefined });
    }
    let depthStencil: GPUDepthStencilState | undefined;
    if (depthFormat) {
      const fmt = formatOf(depthFormat, this.features)!;
      const depthTest = (depthControl >> 1) & 1, depthWrite = (depthControl >> 2) & 1, stencilTest = depthControl & 1;
      const face = (cmp: number, fail: number, pass: number, zfail: number): GPUStencilFaceState => stencilTest
        ? { compare: COMPARE[cmp], failOp: STENCIL_OP[fail], passOp: STENCIL_OP[pass], depthFailOp: STENCIL_OP[zfail] }
        : { compare: 'always', failOp: 'keep', passOp: 'keep', depthFailOp: 'keep' };
      const front = face((depthControl >> 8) & 7, (depthControl >> 11) & 7, (depthControl >> 14) & 7, (depthControl >> 17) & 7);
      const back = (depthControl >> 7) & 1 ? face((depthControl >> 20) & 7, (depthControl >> 23) & 7, (depthControl >> 26) & 7, (depthControl >> 29) & 7) : front;
      depthStencil = { format: fmt.format, depthWriteEnabled: depthTest ? !!depthWrite : false,
        depthCompare: depthTest ? COMPARE[(depthControl >> 4) & 7] : 'always',
        ...(fmt.stencil ? { stencilFront: front, stencilBack: back, stencilReadMask: (stencilMasks >> 8) & 0xFF,
          stencilWriteMask: stencilTest ? (stencilMasks >> 16) & 0xFF : 0 } : {}),
        depthBias: depthBias | 0, depthBiasSlopeScale: slopeBias };
    }
    const strip = topology === 2 || topology === 4;
    // No pixel shader: depth only. With colour targets bound (and nothing written to them), WebGPU
    // still wants a fragment stage for them: an empty one, every write mask 0. With no attachment at
    // all there is nothing to draw (the draw is skipped).
    if (!depthStencil && !targets.some(t => t)) return null;
    let fragment: GPUFragmentState | undefined;
    if (ps) fragment = { module: ps.module, entryPoint: 'main', targets };
    else if (targets.some(t => t)) {
      this.emptyFs ??= this.dev.createShaderModule({ code: '@fragment fn main() {}', label: 'empty fragment' });
      fragment = { module: this.emptyFs, entryPoint: 'main', targets: targets.map(t => t ? { ...t, writeMask: 0, blend: undefined } : null) };
    }
    return {
      label,
      layout: this.dev.createPipelineLayout({ bindGroupLayouts: [this.group0Layout, group1] }),
      vertex: { module: vs.module, entryPoint: 'main' },
      fragment,
      primitive: { topology: TOPOLOGY[topology] ?? 'triangle-list', stripIndexFormat: strip ? 'uint32' : undefined,
        cullMode: CULL[cull] ?? 'none', frontFace: 'cw',
        unclippedDepth: !depthClip && this.features.has('depth-clip-control') ? true : undefined },
      depthStencil,
    };
  }
}
