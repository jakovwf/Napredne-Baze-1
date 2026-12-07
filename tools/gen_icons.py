"""Generiše PWA ikonice i favicon iz jedne izvorne slike (JPEG/PNG, bez providnosti).

    python tools/gen_icons.py tools/logo-source.jpeg [izlazni_folder]

Podrazumevani izlaz je apps/frontend/public. Može se pokretati ponovo: fajlovi se prepisuju.
"""

import json
import math
import sys
from pathlib import Path

from PIL import Image

LANCZOS = Image.Resampling.LANCZOS
ROOT = Path(__file__).resolve().parent.parent

ANY_SIZES_FALLBACK = [72, 96, 128, 144, 152, 192, 384, 512]
MASKABLE_SIZES = [192, 512]
APPLE_SIZE = 180
FAVICON_SIZES = [16, 32, 48]
SAFE_RADIUS = 0.40  # maskable: bezbedna zona je krug prečnika 80% stranice
SMALL_MARGIN = 0.08  # favicon: uži okvir oko logoa, da ostane čitljiv na 16-48 px
BG_THRESHOLD = 60  # zbir |r|+|g|+|b| razlike od pozadine iznad kog je piksel sadržaj


def center_square(im):
    w, h = im.size
    s = min(w, h)
    left, top = (w - s) // 2, (h - s) // 2
    if (w, h) != (s, s):
        print(f"isečeno u kvadrat {s}x{s}: {w - s}px po širini, {h - s}px po visini (centrirano)")
    else:
        print(f"izvor je već kvadratan ({w}x{h}), ništa nije isečeno")
    return im.crop((left, top, left + s, top + s))


def corner_bg(im, patch=16):
    w, h = im.size
    px = []
    for x0, y0 in [(0, 0), (w - patch, 0), (0, h - patch), (w - patch, h - patch)]:
        px += list(im.crop((x0, y0, x0 + patch, y0 + patch)).getdata())
    return tuple(sorted(p[i] for p in px)[len(px) // 2] for i in range(3))


def content_bbox(im, bg):
    data = [
        255 if abs(p[0] - bg[0]) + abs(p[1] - bg[1]) + abs(p[2] - bg[2]) > BG_THRESHOLD else 0
        for p in im.getdata()
    ]
    m = Image.new("L", im.size)
    m.putdata(data)
    return m.getbbox()


def on_bg(logo_sq, bg, size, content_frac_of_logo, target_frac):
    """logo_sq skalira tako da sadržaj (content_frac_of_logo) zauzme target_frac platna."""
    scale = min(1.0, target_frac / content_frac_of_logo)
    inner = max(1, round(size * scale))
    canvas = Image.new("RGB", (size, size), bg)
    off = (size - inner) // 2
    canvas.paste(logo_sq.resize((inner, inner), LANCZOS), (off, off))
    return canvas


def manifest_any_sizes(out):
    mf = out / "manifest.webmanifest"
    if not mf.exists():
        return ANY_SIZES_FALLBACK
    icons = json.loads(mf.read_text(encoding="utf-8")).get("icons", [])
    sizes = sorted({int(i["sizes"].split("x")[0]) for i in icons if i.get("purpose", "any") == "any"})
    return sizes or ANY_SIZES_FALLBACK


def main():
    sys.stdout.reconfigure(encoding="utf-8")  # windows konzola je cp1252
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    src = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / "apps" / "frontend" / "public"
    (out / "icons").mkdir(parents=True, exist_ok=True)

    im = center_square(Image.open(src).convert("RGB"))
    S = im.size[0]
    bg = corner_bg(im)
    bbox = content_bbox(im, bg)
    if bbox is None:
        sys.exit("na slici nije pronađen sadržaj različit od pozadine")
    print(f"pozadina (medijana uglova): #{bg[0]:02x}{bg[1]:02x}{bg[2]:02x}, sadržaj: {bbox}")

    # najdalja tačka sadržaja od centra, kao udeo stranice
    c = S / 2
    r_content = max(math.hypot(x - c, y - c) for x in bbox[0::2] for y in bbox[1::2]) / S

    # any: cela slika kakva jeste (izvor već ima svoj okvir)
    for s in manifest_any_sizes(out):
        im.resize((s, s), LANCZOS).save(out / "icons" / f"icon-{s}x{s}.png", optimize=True)

    # maskable: sadržaj u krugu poluprečnika 40% (centralnih 80%)
    for s in MASKABLE_SIZES:
        on_bg(im, bg, s, r_content, SAFE_RADIUS * 0.97).save(
            out / "icons" / f"maskable-icon-{s}x{s}.png", optimize=True
        )

    # apple-touch-icon: neprovidno, iOS sam zaobljuje uglove
    im.resize((APPLE_SIZE, APPLE_SIZE), LANCZOS).save(
        out / "icons" / f"apple-touch-icon-{APPLE_SIZE}x{APPLE_SIZE}.png", optimize=True
    )

    # favicon: kvadrat oko sadržaja sa malim okvirom, pa svaka veličina posebno (Lanczos)
    bw, bh = bbox[2] - bbox[0], bbox[3] - bbox[1]
    side = round(max(bw, bh) * (1 + 2 * SMALL_MARGIN))
    cx, cy = (bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2
    tight = Image.new("RGB", (side, side), bg)
    tight.paste(im.crop((round(cx - side / 2), round(cy - side / 2),
                         round(cx + side / 2), round(cy + side / 2))), (0, 0))
    frames = [tight.resize((s, s), LANCZOS) for s in FAVICON_SIZES]
    frames[-1].save(out / "favicon.ico", format="ICO",
                    sizes=[(s, s) for s in FAVICON_SIZES], append_images=frames[:-1])
    print(f"gotovo: {out}")


if __name__ == "__main__":
    main()
