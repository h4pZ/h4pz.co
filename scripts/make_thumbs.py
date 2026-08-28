# /// script
# requires-python = ">=3.10"
# dependencies = ["pillow"]
# ///
"""Chapter-thumbnail matrix generator (PMPP notes).

Every output filename encodes the exact combination that produced it:

  n{NUM}__{family}-{weight}__{fig}__{lig}__{brk}__sz{..}__tr{..}__rot{..}__bg-{..}.png

e.g. n12__rustica-bold__lnum__ligon__brk__sz45__tr18__rot45__bg-frostdark.png

Glyphs are set at a large point size, rotated, then downsampled, so rotation
never costs edge quality. Size is the fraction of the canvas covered by the
rotated artwork's longer side.
"""
import argparse
import itertools
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageFilter

BASE = Path("/home/h4pz/repos/h4pz.co/static/images/blog/pmpp-5e/nvidia_platano_chip.jpeg")
BASE_OVERRIDE = None
OUT = Path(__file__).resolve().parent.parent / "build" / "thumb-matrix"
RED = "#f70067"          # --secondary-color, dark theme. the only colour used.
SIZE = 400               # square canvas for the matrix
RENDER_PT = 400          # supersampled type size, downscaled after rotating
FONTDIR = Path("/usr/share/fonts")

FAMILIES = {"nihon": "Nihon", "rustica": "NihonRustica",
            "linear": "NihonLinear", "border": "NihonBorder"}
WEIGHTS = ["Thin", "Light", "Regular", "Medium", "Bold", "Heavy"]
FIGURES = {"lnum": ["lnum"], "onum": ["onum"]}          # lining vs oldstyle digits
LIGS = {"ligon": ["liga", "calt"], "ligoff": ["-liga", "-calt"]}
BRACKETS = {"brk": True, "nobrk": False}
SIZES = {"sz30": 0.30, "sz45": 0.45, "sz60": 0.60, "sz75": 0.75}
TRACKS = {"tr0": 0.0, "tr08": 0.08, "tr18": 0.18, "tr30": 0.30}   # letter-spacing, em
BGS = ["asis", "blursoft", "blurheavy", "frostlight", "frostdark"]
ROT = 90                 # degrees clockwise


def base_image(size=SIZE):
    im = Image.open(BASE_OVERRIDE or BASE).convert("RGB")
    s = min(im.size)
    im = im.crop(((im.width - s) // 2, (im.height - s) // 2,
                  (im.width + s) // 2, (im.height + s) // 2))
    return im.resize((size, size), Image.LANCZOS)


def treat(im, bg):
    if bg == "asis":
        return im
    if bg == "blursoft":
        return im.filter(ImageFilter.GaussianBlur(im.width * 0.015))
    if bg == "blurheavy":
        return im.filter(ImageFilter.GaussianBlur(im.width * 0.045))
    if bg == "frostlight":
        im = im.filter(ImageFilter.GaussianBlur(im.width * 0.035))
        return Image.blend(im, Image.new("RGB", im.size, "#ffffff"), 0.35)
    if bg == "frostdark":
        im = im.filter(ImageFilter.GaussianBlur(im.width * 0.035))
        return Image.blend(im, Image.new("RGB", im.size, "#121217"), 0.45)
    raise ValueError(bg)


def font_path(family, weight):
    p = FONTDIR / f"{FAMILIES[family]}-{weight}.otf"
    return p if p.exists() else None


def layout(text, font, feats, track_em):
    """Per-glyph x positions with manual tracking, plus the combined ink bbox."""
    scratch = ImageDraw.Draw(Image.new("RGB", (10, 10)))
    extra = track_em * font.size
    xs, x = [], 0.0
    for ch in text:
        xs.append(x)
        x += font.getlength(ch, features=feats) + extra
    x0 = y0 = 1e9
    x1 = y1 = -1e9
    for ch, cx in zip(text, xs):
        b = scratch.textbbox((cx, 0), ch, font=font, features=feats)
        x0, y0, x1, y1 = min(x0, b[0]), min(y0, b[1]), max(x1, b[2]), max(y1, b[3])
    return xs, (x0, y0, x1, y1)


def type_layer(text, path, feats, track_em, rot):
    """Set the text large on transparency, rotate clockwise, trim to ink."""
    font = ImageFont.truetype(str(path), RENDER_PT, layout_engine=ImageFont.Layout.RAQM)
    xs, box = layout(text, font, feats, track_em)
    w, h = box[2] - box[0], box[3] - box[1]
    pad = RENDER_PT
    layer = Image.new("RGBA", (int(w + 2 * pad), int(h + 2 * pad)), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for ch, cx in zip(text, xs):
        d.text((pad + cx - box[0], pad - box[1]), ch, font=font, fill=RED, features=feats)
    layer = layer.crop(layer.getbbox())
    if rot:
        layer = layer.rotate(-rot, expand=True, resample=Image.BICUBIC)  # -ve = clockwise
        layer = layer.crop(layer.getbbox())
    return layer


def render(num, family, weight, fig, lig, brk, szkey, trackkey, bg,
           rot=ROT, canvas=SIZE):
    path = font_path(family, weight)
    if path is None:
        return None
    text = f"[{num}]" if BRACKETS[brk] else str(num)
    feats = FIGURES[fig] + LIGS[lig] + ["kern"]
    layer = type_layer(text, path, feats, TRACKS[trackkey], rot)

    target = SIZES[szkey] * canvas
    scale = target / max(layer.size)
    layer = layer.resize((max(1, round(layer.width * scale)),
                          max(1, round(layer.height * scale))), Image.LANCZOS)

    im = treat(base_image(canvas), bg)
    im.paste(layer, ((canvas - layer.width) // 2, (canvas - layer.height) // 2), layer)
    return im


def name(num, family, weight, fig, lig, brk, szkey, trackkey, bg, rot=ROT):
    return (f"n{num}__{family}-{weight.lower()}__{fig}__{lig}__{brk}"
            f"__{szkey}__{trackkey}__rot{rot}__bg-{bg}.png")


def sheet(cells, cols, path, cell=400, pad=14, labelh=30):
    rows = (len(cells) + cols - 1) // cols
    sh = Image.new("RGB", (cols * cell + (cols + 1) * pad,
                           rows * (cell + labelh) + (rows + 1) * pad), "#0b0b0f")
    d = ImageDraw.Draw(sh)
    try:
        lf = ImageFont.truetype("/usr/share/fonts/TTF/DejaVuSansMono.ttf", 13)
    except OSError:
        lf = ImageFont.load_default()
    for i, (im, label) in enumerate(cells):
        r, c = divmod(i, cols)
        x, y = pad + c * (cell + pad), pad + r * (cell + labelh + pad)
        sh.paste(im.resize((cell, cell), Image.LANCZOS), (x, y))
        d.text((x, y + cell + 8), label, font=lf, fill="#c8c8c8")
    sh.save(path)
    return path


SPEC = ("FAMILY", "WEIGHT", "FIG", "LIG", "BRK", "SZ", "TR", "BG")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--num", default="12")
    ap.add_argument("--rot", type=int, default=ROT, help="degrees clockwise")
    ap.add_argument("--canvas", type=int, default=SIZE)
    ap.add_argument("--one", nargs=8, metavar=SPEC)
    ap.add_argument("--all-chapters", nargs=8, metavar=SPEC)
    ap.add_argument("--base", help="background image (defaults to the PMPP cover)")
    ap.add_argument("--out-dir", help="where --all-chapters writes")
    ap.add_argument("--count", type=int, default=25, help="how many chapters")
    ap.add_argument("--ext", default="png", choices=["png", "jpg"])
    ap.add_argument("--quality", type=int, default=88)
    a = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    R = a.rot
    global BASE_OVERRIDE
    if a.base:
        BASE_OVERRIDE = Path(a.base)

    if a.one:
        f, w, fg, lg, bk, sz, tr, bg = a.one
        p = OUT / name(a.num, f, w, fg, lg, bk, sz, tr, bg, R)
        render(a.num, f, w, fg, lg, bk, sz, tr, bg, R, a.canvas).save(p)
        print(p); return

    if a.all_chapters:
        f, w, fg, lg, bk, sz, tr, bg = a.all_chapters
        d = Path(a.out_dir) if a.out_dir else OUT / "chapters"
        d.mkdir(parents=True, exist_ok=True)
        for n in range(1, a.count + 1):
            im = render(str(n), f, w, fg, lg, bk, sz, tr, bg, R, a.canvas)
            out = d / f"ch{n:02d}.{a.ext}"
            im.save(out, quality=a.quality) if a.ext == "jpg" else im.save(out)
        print(f"wrote {a.count} chapter images to {d}"); return

    N = a.num
    def emit(num, f, w, fg, lg, bk, sz, tr, bg):
        im = render(num, f, w, fg, lg, bk, sz, tr, bg, R, a.canvas)
        if im is not None:
            im.save(OUT / name(num, f, w, fg, lg, bk, sz, tr, bg, R))
        return im

    # A: every family x weight
    cells = [(im, f"{f}-{w.lower()}")
             for f, w in itertools.product(FAMILIES, WEIGHTS)
             if (im := emit(N, f, w, "lnum", "ligon", "brk", "sz60", "tr18", "frostdark"))]
    print(sheet(cells, 6, OUT / "SHEET-A-families-weights.png"))

    # B: figures x ligatures
    cells = [(emit(N, f, "Bold", fg, lg, "brk", "sz60", "tr18", "frostdark"),
              f"{f}-bold {fg} {lg}")
             for f, fg, lg in itertools.product(FAMILIES, FIGURES, LIGS)]
    print(sheet(cells, 4, OUT / "SHEET-B-figures-ligatures.png"))

    # C: size x background, per family
    for f in FAMILIES:
        cells = [(emit(N, f, "Bold", "lnum", "ligon", "brk", sz, "tr18", bg),
                  f"{f}-bold {sz} {bg}")
                 for sz, bg in itertools.product(SIZES, BGS)]
        print(sheet(cells, 5, OUT / f"SHEET-C-size-bg-{f}.png"))

    # D: digit count, bracketed vs bare
    cells = [(emit(n, f, "Bold", "lnum", "ligon", bk, "sz60", "tr18", "frostdark"),
              f"{f}-bold {bk} [{n}]")
             for f, bk, n in itertools.product(FAMILIES, BRACKETS, ["1", "9", "12", "25"])]
    print(sheet(cells, 8, OUT / "SHEET-D-digit-count.png"))

    # E: tracking
    cells = [(emit(N, f, "Bold", "lnum", "ligon", bk, "sz60", tr, "frostdark"),
              f"{f}-bold {bk} {tr}")
             for f, bk, tr in itertools.product(FAMILIES, BRACKETS, TRACKS)]
    print(sheet(cells, 8, OUT / "SHEET-E-tracking.png"))

    # F: brackets vs bare, across weights
    cells = [(emit(N, f, w, "lnum", "ligon", bk, "sz60", "tr18", "frostdark"),
              f"{f}-{w.lower()} {bk}")
             for f, w, bk in itertools.product(FAMILIES, ["Light", "Bold"], BRACKETS)]
    print(sheet(cells, 4, OUT / "SHEET-F-brackets.png"))


if __name__ == "__main__":
    main()
