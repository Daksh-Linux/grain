#!/usr/bin/env python3
"""Regenerate icons/192.png and icons/512.png.

Uses Pillow, which grain already depends on - unlike tab and save, which draw
their icons with stdlib zlib because they have no other reason to pull one in.

    venv/bin/python make_icons.py
"""

import os

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "icons")

INK = (27, 28, 26)
AMBER = (237, 171, 114)


def draw_icon(size):
    # 4x supersample, then downsample - Pillow has no antialiased draw
    s = size * 4
    img = Image.new("RGB", (s, s), INK)
    d = ImageDraw.Draw(img)

    # The six-bladed Grain aperture uses the same 32-unit drawing as the wordmark.
    rim = [(16, 2.7), (27.5, 9.3), (27.5, 22.7), (16, 29.3), (4.5, 22.7), (4.5, 9.3)]
    ends = [(23.65, 15.95), (19.85, 22.55), (12.2, 22.7), (8.35, 16.05), (12.15, 9.45), (19.8, 9.3)]
    scale = s / 42
    def point(p):
        return tuple(round(s / 2 + (v - 16) * scale) for v in p)
    width = round(2 * scale)
    d.line([point(p) for p in rim + [rim[0]]], fill=AMBER, width=width, joint="curve")
    for start, end in zip(rim, ends):
        d.line([point(start), point(end)], fill=AMBER, width=width)

    return img.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(OUT, exist_ok=True)
    for size in (192, 512):
        path = os.path.join(OUT, "%d.png" % size)
        draw_icon(size).save(path, "PNG", optimize=True)
        print("wrote", path)


if __name__ == "__main__":
    main()
