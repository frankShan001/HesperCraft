import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SIZE = 216
RADIUS = 48


def radial_gradient(size, center_rgb, edge_rgb):
    h = w = size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    cx = cy = w / 2
    dist = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
    max_d = math.hypot(cx, cy)
    t = np.clip(dist / max_d, 0, 1)[..., None]
    c0 = np.array(center_rgb, dtype=np.float32)
    c1 = np.array(edge_rgb, dtype=np.float32)
    rgb = c0 * (1 - t) + c1 * t
    alpha = np.full((h, w, 1), 255, dtype=np.float32)
    return Image.fromarray(np.concatenate([rgb, alpha], axis=2).astype(np.uint8), 'RGBA')


def rounded_mask(size, radius):
    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


def apply_mask(img, mask):
    out = Image.new('RGBA', img.size, (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def top_gloss(size, radius):
    gloss = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(gloss)
    d.ellipse([size * 0.15, -size * 0.25, size * 0.85, size * 0.45], fill=(255, 255, 255, 70))
    gloss = gloss.filter(ImageFilter.GaussianBlur(8))
    return apply_mask(gloss, rounded_mask(size, radius))


def make_courier():
    master = Path(__file__).resolve().parents[4] / 'src/public/courier/assets/branding/courier-orbit-master.png'
    with Image.open(master) as image:
        # Keep a full-bleed square; the operating system applies its launcher mask.
        return image.convert('RGBA').resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def make_dice():
    bg = radial_gradient(SIZE, (236, 72, 153), (107, 33, 168))
    mask = rounded_mask(SIZE, RADIUS)
    icon = apply_mask(bg, mask)
    gloss = top_gloss(SIZE, RADIUS)
    icon = Image.alpha_composite(icon, gloss)

    drop = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
    dd = ImageDraw.Draw(drop)
    dd.ellipse([50, 178, 166, 200], fill=(0, 0, 0, 70))
    drop = drop.filter(ImageFilter.GaussianBlur(5))
    icon = Image.alpha_composite(icon, drop)

    cx, cy = 108, 110
    a = 56
    top = [(cx, cy - a * 0.6), (cx + a, cy - a * 0.1), (cx, cy + a * 0.4), (cx - a, cy - a * 0.1)]
    left = [(cx - a, cy - a * 0.1), (cx, cy + a * 0.4), (cx, cy + a * 1.1), (cx - a, cy + a * 0.6)]
    right = [(cx + a, cy - a * 0.1), (cx, cy + a * 0.4), (cx, cy + a * 1.1), (cx + a, cy + a * 0.6)]

    cube = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
    dc = ImageDraw.Draw(cube)
    dc.polygon(left, fill=(180, 180, 200, 255))
    dc.polygon(right, fill=(140, 140, 165, 255))
    dc.polygon(top, fill=(245, 245, 252, 255))
    dc.line(left + [left[0]], fill=(255, 255, 255, 180), width=2)
    dc.line(top + [top[0]], fill=(255, 255, 255, 200), width=2)

    def dot(px, py, r, color):
        dc.ellipse([px - r, py - r, px + r, py + r], fill=color)

    tr = 5
    tx, ty = cx, cy + a * 0.15
    dot(tx, ty - 16, tr, (30, 30, 50, 255))
    dot(tx - 18, ty - 4, tr, (30, 30, 50, 255))
    dot(tx + 18, ty - 4, tr, (30, 30, 50, 255))
    dot(tx - 18, ty + 18, tr, (30, 30, 50, 255))
    dot(tx + 18, ty + 18, tr, (30, 30, 50, 255))

    icon = Image.alpha_composite(icon, cube)
    return apply_mask(icon, mask)


if __name__ == '__main__':
    from pathlib import Path
    root = Path(__file__).resolve().parents[4]
    branding = root / 'promotion/assets/branding'
    branding.mkdir(parents=True, exist_ok=True)
    courier = make_courier()
    dice = make_dice()
    courier.save(branding / 'courier_logo.png')
    dice.save(branding / 'dice_logo.png')
    courier.save(root / 'src/public/courier/AppScope/resources/base/media/app_icon.png')
    courier.save(root / 'src/public/courier/entry/src/main/resources/base/media/app_icon.png')
    dice.save(root / 'src/public/examples/dice/AppScope/resources/base/media/app_icon.png')
    print('courier_logo.png + dice_logo.png 已生成（216x216）')
    print('已更新 promotion/assets/branding 和 Courier / dice 工程图标')
