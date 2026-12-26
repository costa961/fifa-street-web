#!/usr/bin/env python3
"""fix_generated.py GENERATED_DIR: prepares ReXGlue's output for one wasm module (safe to run again).

- Memory macros of every *_pch.h: guest addresses go through rex::memory::GuestPtr, which folds the
  console's physical views (the desktop build maps them with the operating system instead).
- The three guest modules are linked together, so a function name that two of them define
  (xstart, register save helpers...) gets the module's suffix in the DLLs.
"""
import re, sys
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

GEN = Path(sys.argv[1])
MODULES = {'default': '', 'fifadllzf_xex': '_fifa', 'FootballCompEngzf_xex': '_comp'}
RAW = '#define REX_RAW_ADDR(x) (base + (u32)(x) + REX_PHYS_HOST_OFFSET(x))'
WASM = '#define REX_RAW_ADDR(x) (rex::memory::GuestPtr<uint8_t*>(nullptr, (u32)(x)))'
ADDRESS = re.compile(r'\(base \+ (?:\(u32\))?(\(\w+\)|\w+) \+ REX_PHYS_HOST_OFFSET\(\w+\)\)')
DEFINE = re.compile(r'^DEFINE_REX_FUNC\((\w+)\)', re.M)

def names(f): return DEFINE.findall(f.read_text())
def rename(job):
    f, table = job
    text = f.read_text()
    new = re.sub(r'\b(?:__imp__)?(' + '|'.join(map(re.escape, table)) + r')\b', lambda m: m[0] + table[m[1]], text)
    if new != text: f.write_text(new)

if __name__ == '__main__':
    for m in MODULES:
        for pch in (GEN / m).glob('*_pch.h'):
            text = pch.read_text()
            if WASM in text: continue
            assert RAW in text, f'{pch}: unexpected memory macros'
            text = ADDRESS.sub(lambda x: f'(REX_RAW_ADDR({x[1]}))', text.replace(RAW, WASM))
            assert 'base + (' not in text.split('// Function Dispatch')[0], f'{pch}: a memory macro was missed'
            pch.write_text(text)
    with ProcessPoolExecutor() as pool:
        owners = defaultdict(set)
        for m in MODULES:
            files = sorted((GEN / m).glob('*.cpp'))
            for found in pool.map(names, files, chunksize=4):
                for n in found: owners[n].add(m)
        clash = {n for n, o in owners.items() if len(o) > 1}
        for m, tag in MODULES.items():
            table = {n: tag for n in clash if m in owners[n]}
            if tag and table:
                list(pool.map(rename, [(f, table) for f in sorted((GEN / m).iterdir()) if f.suffix in ('.cpp', '.h')], chunksize=4))
    print(f'[fix_generated] {sum(map(len, owners.values()))} functions, {len(clash)} names shared by two modules')
