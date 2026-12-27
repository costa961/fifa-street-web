#!/usr/bin/env python3
"""Writes build.ninja for the browser build (runs inside the fifastreet-build image).

  gen_ninja.py --rex DIR --rex-build DIR --gen DIR --out DIR [--opt -O2] [--game-opt -O2]

Targets: runtime (ReXGlue + web-port/runtime), game (the recompiled modules), fifastreet.wasm.
"""
import argparse, os, re
from pathlib import Path

ap = argparse.ArgumentParser()
for a in ('rex', 'rex-build', 'gen', 'out'): ap.add_argument('--' + a, required=True)
ap.add_argument('--opt', default='-O2'); ap.add_argument('--game-opt', default='-O2')
a = ap.parse_args()
WEB = Path(__file__).resolve().parents[1]
REX, GEN, OUT = Path(a.rex), Path(a.gen), Path(a.out)
WASI = os.environ.get('WASI', '/opt/wasi-sdk')
TP = REX / 'thirdparty'

target = '--target=wasm32-wasip1-threads -pthread'
feat = '-msimd128 -mbulk-memory -mnontrapping-fptoint -fwasm-exceptions -mllvm -wasm-enable-sjlj -mllvm -wasm-use-legacy-eh=false'
defs = ('-D_WASI_EMULATED_MMAN -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID '
        '-DIMGUI_DISABLE_DEFAULT_SHELL_FUNCTIONS -DSPDLOG_FMT_EXTERNAL -DSPDLOG_COMPILED_LIB -DNDEBUG -DREXGLUE_BUILD_CONFIG=\\"Release\\" '
        '-DSIMDE_FLOAT16_API=SIMDE_FLOAT16_API_PORTABLE')
common = f'{target} {feat} {defs} -fno-strict-aliasing -fno-delete-null-pointer-checks -w -g0'
inc = ' '.join(f'-I{p}' for p in [
    REX / 'include', Path(a.rex_build) / 'include', REX, REX / 'src', TP, TP / 'fmt/include', TP / 'spdlog/include',
    TP / 'simde', TP / 'tomlplusplus/include', TP / 'cli11/include', TP / 'utfcpp/source', TP / 'xxHash',
    TP / 'disruptorplus/include', TP / 'o1heap/o1heap', TP / 'imgui', TP / 'libmspack/cabextract/mspack',
    TP / 'FFmpeg', TP / 'sdl3/include', WEB / 'runtime', WEB / 'renderer/runtime'])

out = [f'''cxx = {WASI}/bin/clang++
cc = {WASI}/bin/clang
rule cxx
  command = $cxx -std=c++23 -fno-char8_t $flags -MD -MF $out.d -c -o $out $in
  depfile = $out.d
  deps = gcc
  description = $in
rule cc
  command = $cc -std=gnu17 $flags -MD -MF $out.d -c -o $out $in
  depfile = $out.d
  deps = gcc
  description = $in
rule link
  command = $cxx $flags -o $out @$out.rsp $libs
  rspfile = $out.rsp
  rspfile_content = $in
  description = link $out
''']
used = set()
def obj(src, group, flags):
    name = f'{group}/' + re.sub(r'[^A-Za-z0-9_.]', '_', str(src).replace(str(REX) + '/', '').replace(str(GEN) + '/', '').replace(str(WEB) + '/', '')) + '.o'
    assert name not in used, name; used.add(name)
    out.append(f'build {OUT}/{name}: {"cc" if str(src).endswith(".c") else "cxx"} {src}\n  flags = {flags}\n')
    return f'{OUT}/{name}'

# ---- runtime ----
skip = re.compile(r'_win|win32|_msvc|/memory_posix|exception_handler_posix|debug_monitor|cert_monitor|vfs_dump|usbcam|gpu_plugin_loader|/sdl/|/mnk/|/xinput/')
rt = []
for d in ('core', 'system', 'kernel', 'filesystem', 'audio', 'input'):
    for f in sorted((REX / 'src' / d).rglob('*.cpp')):
        if not skip.search(str(f)): rt.append(f)
rt += [REX / 'src/ui' / f for f in (WEB / 'tools/ui_sources.txt').read_text().split()]
rt += [TP / f for f in ('fmt/src/format.cc', 'fmt/src/os.cc', 'aes_128/aes.c', 'libmspack/cabextract/mspack/lzxd.c',
                        'o1heap/o1heap/o1heap.c', 'xxHash/xxhash.c',
                        'imgui/imgui.cpp', 'imgui/imgui_draw.cpp', 'imgui/imgui_tables.cpp', 'imgui/imgui_widgets.cpp')]
rt += sorted((TP / 'spdlog/src').glob('*.cpp'))
RND = WEB / 'renderer'
rnd = sorted((RND / 'runtime').rglob('*.cpp')) + sorted((RND / 'web').rglob('*.cpp'))
rt += sorted((WEB / 'runtime').glob('*.c')) + sorted((WEB / 'runtime').glob('*.cpp'))
objs = [obj(f, 'rt', f'{common} {a.opt} {inc}') for f in rt]
# The renderer has its own headers and rules (no C++ exceptions are thrown in it).
rinc = f'-DCRASH_WEB=1 -DNOMINMAX -include {RND}/web/compat/wasm_compat.h -I{RND}/web/compat -I{RND}/web -I{RND}/runtime -I{TP}/simde/simde -I{TP}/simde'
objs += [obj(f, 'rnd', f'{common} {a.opt} {rinc}') for f in rnd]
out.append(f'build runtime: phony {" ".join(objs)}\n')

# ---- game ----
game = []
TEMPLATE = WEB.parent / 'Installer/recomp-template/src'
for d, tag, extra in (('default', 'main', []), ('fifadllzf_xex', 'fifa', ['stubs.cpp', 'native_libc_hooks.cpp']),
                      ('FootballCompEngzf_xex', 'comp', [])):
    files = sorted((GEN / d).glob('*.cpp'), key=lambda f: -f.stat().st_size) if (GEN / d).is_dir() else []
    # Tables that every module defines under the same name (for functions: fix_generated.py).
    ren = '' if tag == 'main' else ' '.join(f'-D{n}={n}_{tag}' for n in
        ('PPCImageConfig', 'PPCFuncMappings', 'ReXModule_Register', 'ReXModule_GetImageInfo'))
    for f in files: game.append(obj(f, tag, f'{common} -fwrapv-pointer -include {WEB}/runtime/fast_fma.h {a.game_opt} {ren} -I{GEN / d} -I{GEN / d}/.. {inc}'))
    for f in extra:
        if files: game.append(obj(OUT / 'src' / f, tag, f'{common} {a.opt} {ren} -I{GEN / d} {inc}'))
    if tag == 'fifa' and files:   # hooks of the browser build only
        for f in sorted((WEB / 'runtime/game').glob('*.cpp')): game.append(obj(f, tag, f'{common} {a.opt} {ren} -I{GEN / d} {inc}'))
out.append(f'build game: phony {" ".join(game)}\n')

# Guest address == linear address: the runtime's data, stack and heap stay below 0x20000000.
link = (f'{target} {feat} {a.opt} -Wl,--import-memory,--export-memory,--shared-memory,--max-memory=4294967296 '
        '-Wl,--initial-memory=536870912 -Wl,-z,stack-size=1048576 -Wl,--export=fifa_runtime_end,--export=malloc,--export=free '
        '-Wl,--error-limit=0')
libs = '-lunwind -lsetjmp -lwasi-emulated-mman -lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid'
ff = OUT / 'ffmpeg/lib'
if (ff / 'libavcodec.a').exists(): libs = f'{ff}/libavcodec.a {ff}/libavutil.a ' + libs
out.append(f'build {OUT}/fifastreet.wasm: link {" ".join(objs + game)}\n  flags = {link}\n  libs = {libs}\n')
out.append(f'build {OUT}/runtime_only.wasm: link {" ".join(objs)}\n  flags = {link}\n  libs = {libs}\n')  # lists what the runtime still needs
out.append(f'build wasm: phony {OUT}/fifastreet.wasm\ndefault wasm\n')
OUT.mkdir(parents=True, exist_ok=True)
new = '\n'.join(out); p = OUT / 'build.ninja'
if not p.exists() or p.read_text() != new: p.write_text(new)
print(f'[gen_ninja] runtime {len(objs)} files, game {len(game)} files')
