"""앱 아이콘과 iOS 시작 화면 이미지를 만듭니다. (Pillow 필요)  python3 scripts/make-icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "public" / "icons"
OUT.mkdir(parents=True, exist_ok=True)
INK = (29, 29, 31)
BG = (245, 245, 247)
DOTS = [(224, 85, 138), (138, 95, 208), (30, 154, 102)]
S = 4  # 슈퍼샘플링


def mark(size, scale=1.0):
    """투명 배경 위 로고(체크 + 가족 점 3개)."""
    n = size * S
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    c = n / 2
    cy = n / 2 + n * 0.05 * scale
    u = n * 0.30 * scale
    w = int(n * 0.075 * scale)
    pts = [(c - u * 0.95, cy + u * 0.05), (c - u * 0.25, cy + u * 0.72), (c + u * 0.95, cy - u * 0.62)]
    d.line(pts, fill=(255, 255, 255), width=w, joint="curve")
    for p in (pts[0], pts[-1]):
        d.ellipse([p[0] - w / 2, p[1] - w / 2, p[0] + w / 2, p[1] + w / 2], fill=(255, 255, 255))
    r = n * 0.045 * scale
    for i, col in enumerate(DOTS):
        x = c + (i - 1) * r * 3.1
        y = cy - u * 1.0
        d.ellipse([x - r, y - r, x + r, y + r], fill=col)
    return img.resize((size, size), Image.LANCZOS)


def icon(size, rounded=False, scale=1.0):
    n = size * S
    base = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(base)
    if rounded:
        d.rounded_rectangle([0, 0, n - 1, n - 1], radius=int(n * 0.225), fill=INK)
    else:
        d.rectangle([0, 0, n, n], fill=INK)
    base = base.resize((size, size), Image.LANCZOS)
    base.alpha_composite(mark(size, scale))
    return base


icon(192).save(OUT / "icon-192.png")
icon(512).save(OUT / "icon-512.png")
icon(512, scale=0.78).save(OUT / "icon-maskable-512.png")  # 안전 영역(80%) 안에 들어가도록 축소
icon(180).convert("RGB").save(OUT / "apple-touch-icon.png")
icon(32, rounded=True).save(OUT / "favicon-32.png")

# iOS 시작 화면: 밝은 배경 + 가운데 아이콘 + 앱 이름 없이 단정하게
for w, h in [(1290, 2796), (1179, 2556), (1170, 2532), (1284, 2778), (1125, 2436), (828, 1792), (750, 1334)]:
    img = Image.new("RGB", (w, h), BG)
    s = int(w * 0.22)
    ic = icon(s, rounded=True)
    img.paste(ic, ((w - s) // 2, (h - s) // 2 - int(h * 0.03)), ic)
    img.save(OUT / f"splash-{w}x{h}.png", optimize=True)
print("icons ->", OUT)
