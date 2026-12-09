"""Rebuild the README graphics in assets/readme/.

All text is shaped with HarfBuzz and written as outlines, so the images look the
same on every machine (GitHub serves README SVGs with no web fonts allowed).

This is a docs tool, not part of the package. To run it:

    pip install uharfbuzz fonttools brotli
    mkdir -p scripts/readme-art/fonts && cd scripts/readme-art/fonts
    base=https://raw.githubusercontent.com/google/fonts/main/ofl
    curl -fLO "$base/tirodevanagarihindi/TiroDevanagariHindi-Regular.ttf"
    curl -fLO "$base/tirodevanagarihindi/TiroDevanagariHindi-Italic.ttf"
    curl -fL -o "InstrumentSans[wdth,wght].ttf" "$base/instrumentsans/InstrumentSans%5Bwdth,wght%5D.ttf"
    cd ../../.. && python3 scripts/readme-art/gen.py assets/readme

The fonts are under the SIL Open Font License; they are not committed.
"""

import math
import sys
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

FONTS = Path(__file__).parent / "fonts"
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "assets/readme")
OUT.mkdir(parents=True, exist_ok=True)


def num(v):
    s = f"{v:.1f}"
    s = s.rstrip("0").rstrip(".") if "." in s else s
    return "0" if s in ("-0", "") else s


class Face:
    def __init__(self, file, variations=None):
        path = str(FONTS / file)
        face = hb.Face(hb.Blob.from_file_path(path))
        self.hb = hb.Font(face)
        if variations:
            self.hb.set_variations(variations)
        self.upem = face.upem
        tt = TTFont(path)
        if variations:
            tt = instantiateVariableFont(tt, variations)
        self.glyphs = tt.getGlyphSet()
        self.order = tt.getGlyphOrder()

    def shape(self, text, tracking=0):
        buf = hb.Buffer()
        buf.add_str(text)
        buf.guess_segment_properties()
        hb.shape(self.hb, buf, {"kern": True, "liga": True})
        return buf, tracking

    def width(self, text, size, tracking=0):
        buf, _ = self.shape(text)
        adv = sum(p.x_advance for p in buf.glyph_positions)
        return (adv + tracking * len(buf.glyph_infos)) * size / self.upem

    def path(self, text, size, x, y, anchor="start", tracking=0):
        """Return SVG path data for text with its baseline at y."""
        w = self.width(text, size, tracking)
        if anchor == "middle":
            x -= w / 2
        elif anchor == "end":
            x -= w
        buf, _ = self.shape(text)
        s = size / self.upem
        pen_x = 0
        parts = []
        for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
            name = self.order[info.codepoint]
            pen = SVGPathPen(self.glyphs, ntos=num)
            ox = x + (pen_x + pos.x_offset) * s
            oy = y - pos.y_offset * s
            self.glyphs[name].draw(TransformPen(pen, (s, 0, 0, -s, ox, oy)))
            parts.append(pen.getCommands())
            pen_x += pos.x_advance + tracking
        return "".join(parts)


TIRO = Face("TiroDevanagariHindi-Regular.ttf")
TIRO_IT = Face("TiroDevanagariHindi-Italic.ttf")
SANS = Face("InstrumentSans[wdth,wght].ttf", {"wght": 450, "wdth": 100})
SANS_MED = Face("InstrumentSans[wdth,wght].ttf", {"wght": 600, "wdth": 100})

# Palette: indigo (neel) night, diya light, ivory text.
NEEL = "#1B1D4E"
NEEL_DEEP = "#121337"
SCREEN = "#2A2E74"
AMBER = "#F5A524"
FLAME = "#FFE1A1"
IVORY = "#F3EDE2"
LAVENDER = "#A9AEE0"


def arch_path(cx, base_y, w, h, spring):
    """A pointed (Mughal-style) arch: straight jambs, two arcs meeting at the apex."""
    left, right = cx - w / 2, cx + w / 2
    top = base_y - h
    sy = base_y - spring  # where the jambs stop and the arch begins
    # Each side is a cubic that bulges outward then meets at the apex.
    k = (sy - top)
    return (
        f"M{num(left)} {num(base_y)}V{num(sy)}"
        f"C{num(left)} {num(sy - k * 0.55)} {num(cx - w * 0.18)} {num(top + k * 0.18)} {num(cx)} {num(top)}"
        f"C{num(cx + w * 0.18)} {num(top + k * 0.18)} {num(right)} {num(sy - k * 0.55)} {num(right)} {num(sy)}"
        f"V{num(base_y)}Z"
    )


def star(cx, cy, r, inner=0.62):
    """Eight-pointed star (two overlapping squares), as a 16-point polygon."""
    pts = []
    for i in range(16):
        a = math.pi / 8 * i - math.pi / 2
        rr = r if i % 2 == 0 else r * inner
        pts.append(f"{num(cx + rr * math.cos(a))} {num(cy + rr * math.sin(a))}")
    return "M" + "L".join(pts) + "Z"


def diamond(cx, cy, r):
    return f"M{num(cx)} {num(cy - r)}L{num(cx + r)} {num(cy)}L{num(cx)} {num(cy + r)}L{num(cx - r)} {num(cy)}Z"


def diya(cx, base_y, scale, flame_class="flame"):
    """The mantrana diya from assets/logo.svg, placed with its bowl bottom at base_y."""
    # Logo coordinates: flame 92..338, bowl 342..432, centre x 256.
    s = scale
    tx, ty = cx - 256 * s, base_y - 432 * s
    return f"""
  <g transform="translate({num(tx)} {num(ty)}) scale({s})">
    <g class="{flame_class}">
      <path d="M256 92 C 304 160 336 214 336 258 A 80 80 0 0 1 176 258 C 176 214 208 160 256 92 Z" fill="{AMBER}"/>
      <path d="M256 190 C 280 224 294 250 294 272 A 38 38 0 0 1 218 272 C 218 250 232 224 256 190 Z" fill="{FLAME}"/>
    </g>
    <path d="M120 342 H392 C 384 404 330 432 256 432 C 182 432 128 404 120 342 Z" fill="{IVORY}"/>
  </g>"""


def hero():
    W, H = 1600, 600
    # Window with the jali, on the right.
    cx, base, aw, ah, spring = 1190, 560, 440, 500, 300
    arch = arch_path(cx, base, aw, ah, spring)
    lamp_y = base - 30  # bowl bottom
    glow_cy = lamp_y - 150

    # Jali holes: stars on a square grid, diamonds between them.
    p = 54
    holes = []
    for gy in range(int((base - ah) // p) - 1, int(base // p) + 2):
        for gx in range(int((cx - aw / 2) // p) - 1, int((cx + aw / 2) // p) + 2):
            x, y = gx * p + p / 2, gy * p + p / 2
            holes.append(star(x, y, p * 0.36))
            holes.append(diamond(x + p / 2, y + p / 2, p * 0.13))
    holes_d = "".join(holes)

    tx = 120
    deva = TIRO.path("मंत्रणा", 92, tx, 196)
    word = TIRO.path("mantrana", 170, tx - 6, 352)
    tag = TIRO_IT.path("Counsel before your agent commits.", 44, tx, 448)
    sub = SANS.path("An advisor for your coding agent, on any model your CLIs offer.", 27, tx, 506)

    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" role="img" aria-labelledby="t d">
  <title id="t">mantrana</title>
  <desc id="d">मंत्रणा, mantrana: counsel before your agent commits. A diya's light shines through a carved jali screen.</desc>
  <style>
    @keyframes glow {{ 0%, 100% {{ opacity: 1 }} 38% {{ opacity: .82 }} 55% {{ opacity: .94 }} 72% {{ opacity: .86 }} }}
    @keyframes flicker {{ 0%, 100% {{ transform: scale(1, 1) }} 40% {{ transform: scale(.97, 1.05) }} 70% {{ transform: scale(1.02, .97) }} }}
    .glow {{ animation: glow 3.6s ease-in-out infinite }}
    .flame {{ transform-box: fill-box; transform-origin: 50% 100%; animation: flicker 3.6s ease-in-out infinite }}
    @media (prefers-reduced-motion: reduce) {{ .glow, .flame {{ animation: none }} }}
  </style>
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="{NEEL}"/>
      <stop offset="1" stop-color="{NEEL_DEEP}"/>
    </linearGradient>
    <radialGradient id="light" cx="{cx}" cy="{glow_cy}" r="330" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="{FLAME}"/>
      <stop offset=".28" stop-color="{AMBER}"/>
      <stop offset=".7" stop-color="{AMBER}" stop-opacity=".28"/>
      <stop offset="1" stop-color="{AMBER}" stop-opacity=".06"/>
    </radialGradient>
    <radialGradient id="spill" cx="{cx}" cy="{glow_cy}" r="520" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="{AMBER}" stop-opacity=".13"/>
      <stop offset="1" stop-color="{AMBER}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="halo" cx="{cx}" cy="{lamp_y - 70}" r="105" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="{SCREEN}" stop-opacity=".95"/>
      <stop offset=".6" stop-color="{SCREEN}" stop-opacity=".75"/>
      <stop offset="1" stop-color="{SCREEN}" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="window"><path d="{arch}"/></clipPath>
    <mask id="jali" maskUnits="userSpaceOnUse" x="0" y="0" width="{W}" height="{H}">
      <rect width="{W}" height="{H}" fill="#fff"/>
      <path d="{holes_d}" fill="#000"/>
    </mask>
  </defs>
  <rect width="{W}" height="{H}" rx="28" fill="url(#bg)"/>
  <rect class="glow" width="{W}" height="{H}" rx="28" fill="url(#spill)"/>
  <g clip-path="url(#window)">
    <rect class="glow" x="{cx - aw / 2}" y="{base - ah}" width="{aw}" height="{ah}" fill="url(#light)"/>
    <rect x="{cx - aw / 2}" y="{base - ah}" width="{aw}" height="{ah}" fill="{SCREEN}" mask="url(#jali)"/>
    <circle cx="{cx}" cy="{lamp_y - 70}" r="105" fill="url(#halo)"/>
  </g>
  <path d="{arch}" fill="none" stroke="{AMBER}" stroke-opacity=".55" stroke-width="3"/>
  <path d="{arch_path(cx, base, aw + 36, ah + 30, spring)}" fill="none" stroke="{LAVENDER}" stroke-opacity=".22" stroke-width="2"/>
  <rect x="{cx - aw / 2 - 40}" y="{base}" width="{aw + 80}" height="6" rx="3" fill="{LAVENDER}" fill-opacity=".3"/>
  {diya(cx, lamp_y, 0.42)}
  <path d="{deva}" fill="{AMBER}"/>
  <path d="{word}" fill="{IVORY}"/>
  <path d="{tag}" fill="{IVORY}" fill-opacity=".92"/>
  <path d="{sub}" fill="{LAVENDER}"/>
</svg>
"""


THEMES = {
    "light": {
        "ink": "#1E2148", "muted": "#555A8A", "line": "#9DA2CC", "panel": "#EEF0FB",
        "panel_line": "#C9CDEE", "accent": "#C77A00", "down": "#7479B4",
    },
    "dark": {
        "ink": "#ECE7DD", "muted": "#A9AEE0", "line": "#4C5194", "panel": "#1E2152",
        "panel_line": "#3A3F86", "accent": AMBER, "down": "#8F95D6",
    },
}


def arrow(x1, y1, x2, y2, color, width=3, head=11):
    ang = math.atan2(y2 - y1, x2 - x1)
    hx1 = x2 - head * math.cos(ang - 0.45)
    hy1 = y2 - head * math.sin(ang - 0.45)
    hx2 = x2 - head * math.cos(ang + 0.45)
    hy2 = y2 - head * math.sin(ang + 0.45)
    return (
        f'<path d="M{num(x1)} {num(y1)}L{num(x2)} {num(y2)}" stroke="{color}" stroke-width="{width}" stroke-linecap="round"/>'
        f'<path d="M{num(hx1)} {num(hy1)}L{num(x2)} {num(y2)}L{num(hx2)} {num(hy2)}" fill="none" stroke="{color}" '
        f'stroke-width="{width}" stroke-linecap="round" stroke-linejoin="round"/>'
    )


def flow(theme):
    t = THEMES[theme]
    W, H = 1200, 560
    line_y = 120
    xs = [250, 600, 950]
    labels = [
        ("Before it commits", "to an approach"),
        ("When an error", "keeps coming back"),
        ("Before it says", "the task is done"),
    ]
    out = []
    # Session line.
    out.append(f'<path d="{SANS_MED.path("Your agent works on a task", 26, 60, 62)}" fill="{t["muted"]}"/>')
    out.append(f'<path d="M60 {line_y}H1112" stroke="{t["line"]}" stroke-width="4" stroke-linecap="round"/>')
    out.append(arrow(1100, line_y, 1140, line_y, t["line"], width=4, head=14))
    out.append(f'<path d="{SANS_MED.path("Done", 26, 1140, 62, anchor="end")}" fill="{t["muted"]}"/>')

    panel_y, panel_h = 330, 190
    for x, (a, b) in zip(xs, labels):
        # Consult point: a small flame on the line.
        out.append(f'<circle cx="{x}" cy="{line_y}" r="17" fill="{t["panel"]}" stroke="{t["accent"]}" stroke-width="4"/>')
        out.append(f'<path d="M{x} {line_y - 10}C{x + 6} {line_y - 3} {x + 8} {line_y + 2} {x + 8} {line_y + 4}A8 8 0 0 1 {x - 8} {line_y + 4}C{x - 8} {line_y + 2} {x - 6} {line_y - 3} {x} {line_y - 10}Z" fill="{t["accent"]}"/>')
        out.append(f'<path d="{SANS.path(a, 27, x, line_y + 66, anchor="middle")}" fill="{t["ink"]}"/>')
        out.append(f'<path d="{SANS.path(b, 27, x, line_y + 100, anchor="middle")}" fill="{t["ink"]}"/>')
        # Session goes down, advice comes back up.
        out.append(arrow(x - 16, line_y + 130, x - 16, panel_y - 14, t["down"]))
        out.append(arrow(x + 16, panel_y - 14, x + 16, line_y + 130, t["accent"]))

    out.append(f'<path d="{SANS.path("session", 22, xs[0] - 30, line_y + 172, anchor="end")}" fill="{t["muted"]}"/>')
    out.append(f'<path d="{SANS.path("guidance", 22, xs[0] + 30, line_y + 172)}" fill="{t["muted"]}"/>')

    # Advisor panel.
    out.append(f'<rect x="60" y="{panel_y}" width="1080" height="{panel_h}" rx="22" fill="{t["panel"]}" stroke="{t["panel_line"]}" stroke-width="2"/>')
    out.append(diya(150, panel_y + 128, 0.2, flame_class="f"))
    out.append(f'<path d="{TIRO.path("The advisor", 46, 220, panel_y + 76)}" fill="{t["ink"]}"/>')
    out.append(f'<path d="{SANS.path("reads every message, tool call and result, then sends back guidance.", 26, 220, panel_y + 122)}" fill="{t["ink"]}"/>')
    out.append(f'<path d="{SANS.path("It can be any model your CLIs offer, run through your own login.", 26, 220, panel_y + 160)}" fill="{t["muted"]}"/>')

    # The diya's bowl is ivory; on the light theme give it an outline so it shows.
    body = "\n  ".join(out)
    if theme == "light":
        body = body.replace(f'fill="{IVORY}"', f'fill="{IVORY}" stroke="{t["ink"]}" stroke-width="10"')
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" role="img" aria-labelledby="t d">
  <title id="t">How mantrana works</title>
  <desc id="d">While your agent works on a task, it consults the advisor at three moments: before it commits to an approach, when an error keeps coming back, and before it says the task is done. Each time, the session goes to the advisor and guidance comes back. The advisor reads every message, tool call and result. It can be any model your CLIs offer, run through your own login.</desc>
  {body}
</svg>
"""


(OUT / "hero.svg").write_text(hero())
for th in THEMES:
    (OUT / f"how-it-works-{th}.svg").write_text(flow(th))
print("written", [p.name for p in OUT.iterdir()])
