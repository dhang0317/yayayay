#!/usr/bin/env python3
"""
build_myhand_average.py
MyHand Font Studio companion script for Google Colab or local Python.

Converts exported `myhand_glyphs.json` (or a folder of `myhand_U+XXXX.png` images)
into .ttf and .woff2 font files using fontTools + scipy/numpy contour tracing.

Usage (Google Colab or local):
    pip install fonttools brotli pillow numpy scipy scikit-image
    python build_myhand_average.py --input myhand_glyphs.json --name MyHandAverage
"""

import argparse
import base64
import io
import json
import os
import re
from pathlib import Path

import numpy as np
from PIL import Image

try:
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    from fontTools.ttLib import TTFont
except ImportError as exc:
    raise SystemExit(
        "Missing dependency 'fontTools'. Run: pip install fonttools brotli pillow numpy scipy scikit-image"
    ) from exc

try:
    from skimage.measure import find_contours
except ImportError:
    find_contours = None


def load_glyph_images(input_path: Path):
    """Return dict mapping char -> grayscale numpy array (0=ink, 255=bg)."""
    glyphs = {}
    if input_path.is_file() and input_path.suffix.lower() == ".json":
        with input_path.open("r", encoding="utf-8") as f:
            data = json.load(f)
        for ch, meta in data.get("glyphs", {}).items():
            data_url = meta.get("dataUrl", "")
            if "," in data_url:
                b64 = data_url.split(",", 1)[1]
                raw = base64.b64decode(b64)
                img = Image.open(io.BytesIO(raw)).convert("L")
                glyphs[ch] = np.array(img)
    elif input_path.is_dir():
        pat = re.compile(r"U\+([0-9A-Fa-f]+)")
        for p in sorted(input_path.glob("*.png")):
            m = pat.search(p.stem)
            if not m:
                continue
            ch = chr(int(m.group(1), 16))
            img = Image.open(p).convert("L")
            glyphs[ch] = np.array(img)
    else:
        raise SystemExit(f"Unsupported input path: {input_path}")
    return glyphs


def bitmap_to_ttglyph(gray: np.ndarray, upm: int = 1000, threshold: int = 128):
    """Trace contours from a grayscale glyph image into a TrueType glyph."""
    pen = TTGlyphPen(None)
    h, w = gray.shape
    scale = (upm * 0.82) / max(w, h, 1)
    y_offset = int(upm * 0.08)
    x_offset = int((upm - w * scale) * 0.5)

    if find_contours is None:
        # Fallback: coarse horizontal run rectangles when scikit-image is absent
        mask = gray < threshold
        for y in range(0, h, 2):
            row = mask[y]
            x = 0
            while x < w:
                if row[x]:
                    start = x
                    while x < w and row[x]:
                        x += 1
                    x0 = int(x_offset + start * scale)
                    x1 = int(x_offset + x * scale)
                    y0 = int(y_offset + (h - y - 2) * scale)
                    y1 = int(y_offset + (h - y) * scale)
                    pen.moveTo((x0, y0))
                    pen.lineTo((x0, y1))
                    pen.lineTo((x1, y1))
                    pen.lineTo((x1, y0))
                    pen.closePath()
                else:
                    x += 1
        return pen.glyph()

    contours = find_contours(gray, level=threshold)
    for contour in contours:
        # Subsample gently for cleaner curves
        pts = contour[::2]
        if len(pts) < 3:
            continue
        first_y, first_x = pts[0]
        pen.moveTo((int(x_offset + first_x * scale), int(y_offset + (h - first_y) * scale)))
        for py, px in pts[1:]:
            pen.lineTo((int(x_offset + px * scale), int(y_offset + (h - py) * scale)))
        pen.closePath()
    return pen.glyph()


def build_font(glyph_images: dict, font_name: str, out_dir: Path):
    upm = 1000
    out_dir.mkdir(parents=True, exist_ok=True)

    glyph_order = [".notdef", "space"]
    cmap = {32: "space"}
    hmtx = {".notdef": (500, 0), "space": (320, 0)}

    empty_pen = TTGlyphPen(None)
    glyphs = {".notdef": empty_pen.glyph(), "space": empty_pen.glyph()}

    for ch, gray in sorted(glyph_images.items(), key=lambda kv: ord(kv[0])):
        cp = ord(ch)
        gname = f"uni{cp:04X}"
        glyph_order.append(gname)
        cmap[cp] = gname
        hmtx[gname] = (int(upm * 0.72), 40)
        glyphs[gname] = bitmap_to_ttglyph(gray, upm=upm)

    fb = FontBuilder(upm, isTTF=True)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics(hmtx)
    fb.setupHorizontalHeader(ascent=820, descent=-180)
    fb.setupNameTable(
        {
            "familyName": font_name,
            "styleName": "Regular",
            "fullName": f"{font_name} Regular",
            "psName": f"{font_name}-Regular",
        }
    )
    fb.setupOS2()
    fb.setupPost()

    ttf_path = out_dir / f"{font_name}.ttf"
    fb.save(str(ttf_path))
    print(f"Saved TTF: {ttf_path}")

    woff2_path = out_dir / f"{font_name}.woff2"
    try:
        font = TTFont(str(ttf_path))
        font.flavor = "woff2"
        font.save(str(woff2_path))
        print(f"Saved WOFF2: {woff2_path}")
    except Exception as exc:
        print(f"Skipped WOFF2 ({exc}). Install 'brotli' to enable WOFF2 output.")


def main():
    parser = argparse.ArgumentParser(description="Build TTF/WOFF2 from MyHand Font Studio exports.")
    parser.add_argument("--input", required=True, help="Path to myhand_glyphs.json or PNG directory")
    parser.add_argument("--name", default="MyHandAverage", help="Output font family name")
    parser.add_argument("--out", default="dist_font", help="Output directory")
    args = parser.parse_args()

    glyph_images = load_glyph_images(Path(args.input))
    if not glyph_images:
        raise SystemExit("No glyphs found in input.")
    print(f"Loaded {len(glyph_images)} glyphs. Building font '{args.name}'...")
    build_font(glyph_images, args.name, Path(args.out))


if __name__ == "__main__":
    main()
