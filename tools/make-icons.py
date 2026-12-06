#!/usr/bin/env python3
"""Draws the app icons (a browser window on a monitor) at the sizes webOS asks for.

Run from the repo root: python3 tools/make-icons.py
"""
import os

from PIL import Image, ImageDraw

SIZES = (80, 130, 160)
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'assets')

BG = (16, 20, 24, 255)
SCREEN = (30, 41, 54, 255)
FRAME = (232, 238, 245, 255)
ACCENT = (61, 139, 253, 255)


def draw(size):
    # Everything is laid out in 1/160ths of the icon and scaled, so every size matches
    s = size / 160.0
    img = Image.new('RGBA', (size, size), BG)
    d = ImageDraw.Draw(img)

    def box(x0, y0, x1, y1):
        return [x0 * s, y0 * s, x1 * s, y1 * s]

    line = max(2, int(round(6 * s)))
    # Monitor
    d.rounded_rectangle(box(24, 36, 136, 112), radius=8 * s, outline=FRAME, width=line,
                        fill=SCREEN)
    # Stand
    d.rectangle(box(74, 112, 86, 124), fill=FRAME)
    d.rounded_rectangle(box(52, 124, 108, 134), radius=5 * s, fill=FRAME)
    # Browser chrome: a bar with three dots
    d.rectangle(box(24, 36, 136, 54), fill=(44, 58, 74, 255))
    for i, x in enumerate((36, 50, 64)):
        d.ellipse(box(x - 4, 41, x + 4, 49),
                  fill=(224, 90, 90, 255) if i == 0 else
                  (224, 178, 90, 255) if i == 1 else
                  (110, 200, 130, 255))
    # Page content: a heading rule and two paragraphs
    d.rounded_rectangle(box(38, 66, 96, 74), radius=3 * s, fill=ACCENT)
    for y in (84, 96):
        d.rounded_rectangle(box(38, y, 122, y + 6), radius=3 * s, fill=(120, 140, 160, 255))
    return img


for size in SIZES:
    path = os.path.join(OUT, 'icon%d.png' % size)
    draw(size).save(path)
    print(path)
