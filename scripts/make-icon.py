#!/usr/bin/env python3
"""Generate the Prolink Lights app icon as an .icns file."""
import math
import os
import sys
from PIL import Image, ImageDraw, ImageFilter

OUT = sys.argv[1] if len(sys.argv) > 1 else "build/AppIcon.icns"
ICONSET = os.path.splitext(OUT)[0] + ".iconset"


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def hexagon(cx, cy, r, rot=math.pi / 6):
    return [(cx + math.cos(rot + i * math.pi / 3) * r, cy + math.sin(rot + i * math.pi / 3) * r) for i in range(6)]


def make_icon(size=1024):
    base = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    # Rounded square background
    bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(bg)
    margin = int(size * 0.065)
    rect = (margin, margin, size - margin, size - margin)
    d.rounded_rectangle(rect, radius=int(size * 0.23), fill=(10, 13, 28, 255))
    # Vertical gradient clipped through a rounded mask.
    grad = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grad)
    for y in range(size):
        t = y / (size - 1)
        if t < 0.55:
            c = lerp((7, 10, 22), (19, 16, 42), t / 0.55)
        else:
            c = lerp((19, 16, 42), (8, 14, 26), (t - 0.55) / 0.45)
        gd.line([(0, y), (size, y)], fill=(*c, 255))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(rect, radius=int(size * 0.23), fill=255)
    base.paste(grad, (0, 0), mask)

    # Coloured ambient glows.
    glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((size * 0.10, size * 0.25, size * 0.68, size * 0.95), fill=(0, 220, 190, 125))
    gd.ellipse((size * 0.34, -size * 0.05, size * 0.95, size * 0.62), fill=(130, 80, 235, 160))
    gd.ellipse((size * 0.40, size * 0.55, size * 0.92, size * 1.02), fill=(255, 70, 140, 95))
    glow = glow.filter(ImageFilter.GaussianBlur(size * 0.12))
    base = Image.alpha_composite(base, Image.composite(glow, Image.new("RGBA", (size, size), (0, 0, 0, 0)), mask))

    # Hexagonal cluster.
    cells = []
    for q in range(-2, 3):
        for r in range(-2, 3):
            s = -q - r
            if max(abs(q), abs(r), abs(s)) <= 2:
                cells.append((q, r))
    order = sorted(cells, key=lambda p: math.hypot(p[0], p[1]))
    cx, cy = size / 2, size / 2
    spacing = size * 0.095
    rhex = spacing * 0.78
    colors = [
        (53, 245, 208), (155, 93, 229), (255, 77, 141), (255, 183, 3),
        (0, 187, 249), (241, 91, 181), (173, 255, 0),
    ]
    draw = ImageDraw.Draw(base)
    for idx, (q, r) in enumerate(order):
        px = cx + 1.5 * spacing * q
        py = cy + math.sqrt(3) * spacing * (r + q / 2)
        if idx == 0:
            col = (240, 250, 255)
        else:
            col = colors[(idx - 1) % len(colors)]
        # Glow layer behind each panel.
        gl = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        ImageDraw.Draw(gl).polygon(hexagon(px, py, rhex * 1.13), fill=(*col, 150))
        gl = gl.filter(ImageFilter.GaussianBlur(size * 0.016))
        base = Image.alpha_composite(base, gl)
        draw = ImageDraw.Draw(base)
        pts = hexagon(px, py, rhex)
        draw.polygon(pts, fill=(*col, 255))
        # Soft highlight for a glassy panel.
        inner = hexagon(px - rhex * 0.08, py - rhex * 0.10, rhex * 0.62)
        draw.polygon(inner, fill=(*lerp(col, (255, 255, 255), 0.35), 170))
        draw.line(pts + [pts[0]], fill=(255, 255, 255, 70), width=max(2, size // 300))

    # Subtle border light.
    bd = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(bd).rounded_rectangle(rect, radius=int(size * 0.23), outline=(255, 255, 255, 45), width=max(2, size // 280))
    base = Image.alpha_composite(base, bd)
    return base


def write_icns(out):
    os.makedirs(ICONSET, exist_ok=True)
    icon = make_icon(1024)
    sizes = {
        "icon_16x16.png": 16, "icon_16x16@2x.png": 32,
        "icon_32x32.png": 32, "icon_32x32@2x.png": 64,
        "icon_128x128.png": 128, "icon_128x128@2x.png": 256,
        "icon_256x256.png": 256, "icon_256x256@2x.png": 512,
        "icon_512x512.png": 512, "icon_512x512@2x.png": 1024,
    }
    for name, size in sizes.items():
        icon.resize((size, size), Image.LANCZOS).save(os.path.join(ICONSET, name))
    os.system(f'iconutil -c icns "{ICONSET}" -o "{out}"')
    print("wrote", out)


if __name__ == "__main__":
    write_icns(OUT)
