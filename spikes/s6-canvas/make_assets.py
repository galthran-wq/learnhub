"""Generates the S6 fixture assets (stdlib only): assets/fig1.png, a 640x480 plot with a solid teal
frame that touches the image edges, so the image box can be located in screenshots to the pixel.
The SVGs (tree.svg, swatch.svg) are hand-written next to it.

    python3 -I make_assets.py fixture/s6-demo/assets
"""
import math
import struct
import sys
import zlib
from pathlib import Path

W, H = 640, 480
TEAL = (0, 150, 150)
BG = (250, 248, 240)
AXIS = (90, 90, 90)
CURVE = (30, 60, 200)


def png(path: Path, px):
    raw = b"".join(b"\x00" + bytes(c for p in row for c in p) for row in px)

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 2, 0, 0, 0))
    data += chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    path.write_bytes(data)


def main(out: Path):
    out.mkdir(parents=True, exist_ok=True)
    px = [[BG] * W for _ in range(H)]
    for y in range(H):
        for x in range(W):
            if x < 10 or y < 10 or x >= W - 10 or y >= H - 10:
                px[y][x] = TEAL
    ox, oy = 60, H // 2
    for x in range(40, W - 40):
        for t in (-1, 0, 1):
            px[oy + t][x] = AXIS
    for y in range(40, H - 40):
        for t in (-1, 0, 1):
            px[y][ox + t] = AXIS
    for x in range(ox, W - 40):
        y = oy - 150 * math.sin((x - ox) / (W - 100 - ox) * 2 * math.pi) * math.exp(-(x - ox) / 600)
        for dy in range(-3, 4):
            for dx in range(-1, 2):
                yy = int(round(y)) + dy
                if 0 <= yy < H:
                    px[yy][x + dx] = CURVE
    png(out / "fig1.png", px)
    print("wrote", out / "fig1.png")


if __name__ == "__main__":
    main(Path(sys.argv[1] if len(sys.argv) > 1 else "fixture/s6-demo/assets"))
