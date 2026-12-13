#!/usr/bin/env python3
"""Draws the QR Print Agent icons: the tray icon's sheet-out-of-a-printer with a cyan dot.

Writes the MSIX tiles (agent/msix/Assets) and the exe icon (QrPrint.Agent.App/Assets/app.ico).
The outputs are committed; rerun only when the drawing changes:   python3 agent/tools/make-icons.py
Same geometry as Theme.TrayIcon (a 32-unit grid), so the tray, Start menu and Store match.
"""
from pathlib import Path

from PIL import Image, ImageDraw

TONER = (0x17, 0x21, 0x2B, 255)
CYAN = (0x0A, 0x7C, 0x8C, 255)
WHITE = (255, 255, 255, 255)

AGENT = Path(__file__).resolve().parent.parent
MSIX = AGENT / "msix" / "Assets"
APP = AGENT / "QrPrint.Agent.App" / "Assets"


def glyph(size: int) -> Image.Image:
    """The glyph alone, square, transparent, drawn 8x larger and scaled down for smooth edges."""
    ss = 8
    u = size * ss / 32  # one grid unit
    img = Image.new("RGBA", (size * ss, size * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def box(x, y, w, h):
        return [x * u, y * u, (x + w) * u, (y + h) * u]

    # The 32-grid drawing spans x 2..31, y 1..32: shift it up half a unit to centre it.
    def at(x, y, w, h):
        return box(x - 0.5, y - 0.5, w, h)

    d.rectangle(at(8, 2, 16, 14), fill=WHITE, outline=TONER, width=max(1, round(2 * u)))  # the sheet
    d.rectangle(at(3, 13, 26, 11), fill=TONER)  # the printer
    d.rectangle(at(8, 18, 16, 2), fill=WHITE)  # its slot
    d.ellipse(at(18, 18, 13, 13), fill=CYAN, outline=WHITE, width=max(1, round(2 * u)))  # the dot
    return img.resize((size, size), Image.LANCZOS)


def tile(width: int, height: int, glyph_size: int) -> Image.Image:
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    g = glyph(glyph_size)
    img.alpha_composite(g, ((width - glyph_size) // 2, (height - glyph_size) // 2))
    return img


def main() -> None:
    MSIX.mkdir(parents=True, exist_ok=True)
    APP.mkdir(parents=True, exist_ok=True)
    out: dict[str, Image.Image] = {}

    # App list / taskbar icon. Scaled ones sit on the tile colour, keep a margin;
    # targetsize ones fill the square, and the unplated copies are what the taskbar shows.
    for scale, px in ((100, 44), (200, 88)):
        out[f"Square44x44Logo.scale-{scale}.png"] = tile(px, px, round(px * 0.75))
    for px in (16, 24, 32, 48, 256):
        out[f"Square44x44Logo.targetsize-{px}.png"] = tile(px, px, px)
        out[f"Square44x44Logo.targetsize-{px}_altform-unplated.png"] = tile(px, px, px)
    # Start tiles and the Store logo.
    for scale in (100, 200):
        k = scale // 100
        out[f"Square150x150Logo.scale-{scale}.png"] = tile(150 * k, 150 * k, 80 * k)
        out[f"Wide310x150Logo.scale-{scale}.png"] = tile(310 * k, 150 * k, 80 * k)
        out[f"StoreLogo.scale-{scale}.png"] = tile(50 * k, 50 * k, 44 * k)

    for name, img in out.items():
        img.save(MSIX / name, optimize=True)
    glyph(256).save(APP / "app.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)])
    print(f"{len(out)} tiles in {MSIX}, app.ico in {APP}")


if __name__ == "__main__":
    main()
