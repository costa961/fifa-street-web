#!/usr/bin/env python3
"""sync_tree.py SRC DST: makes DST equal to SRC, touching only the files that differ (size or time, then bytes)."""
import filecmp, shutil, sys
from pathlib import Path
src, dst = map(Path, sys.argv[1:3])
for f in src.rglob('*'):
    t = dst / f.relative_to(src)
    if f.is_symlink() and not f.exists(): continue  # a link into a submodule that was not fetched
    if f.is_dir(): t.mkdir(parents=True, exist_ok=True)
    elif not t.exists() or not filecmp.cmp(f, t):
        t.parent.mkdir(parents=True, exist_ok=True); shutil.copy2(f, t)
for t in list(dst.rglob('*')):
    if t.is_file() and not (src / t.relative_to(dst)).exists(): t.unlink()
