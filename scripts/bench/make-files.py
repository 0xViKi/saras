#!/usr/bin/env python3
"""Write the benchmark text files: test-1K.txt ... test-1G.txt.

usage: python3 make-files.py [DIR] [--sizes 1K,1M,10M,100M,1G]

Every file is plain ASCII with LF line endings, 55-byte lines, and the word
NEEDLE on its last line (for search timing). Files that already have the
right size are kept.
"""
import argparse
import os
import sys

UNITS = {"K": 1 << 10, "M": 1 << 20, "G": 1 << 30}
LINE = b"The quick brown fox jumps over the lazy dog 0123456789\n"
LAST = b"NEEDLE is on the last line of this benchmark file.....\n"


def size_of(label: str) -> int:
    return int(label[:-1]) * UNITS[label[-1].upper()]


def write(path: str, size: int) -> None:
    lines = max(size // len(LINE), 1)
    chunk = LINE * 16384
    remaining = lines - 1
    with open(path, "wb") as f:
        while remaining > 0:
            n = min(remaining, 16384)
            f.write(chunk if n == 16384 else LINE * n)
            remaining -= n
        f.write(LAST)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("dir", nargs="?", default=".")
    ap.add_argument("--sizes", default="1K,1M,10M,100M,1G")
    args = ap.parse_args()
    os.makedirs(args.dir, exist_ok=True)
    for label in args.sizes.split(","):
        size = size_of(label)
        path = os.path.join(args.dir, f"test-{label}.txt")
        expected = max(size // len(LINE), 1) * len(LINE)
        if os.path.exists(path) and os.path.getsize(path) == expected:
            print(f"{path} (kept)")
            continue
        write(path, size)
        print(path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
