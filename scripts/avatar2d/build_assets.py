#!/usr/bin/env python3
"""Cut the base illustration and its expression variants into aligned parts."""
import json, sys
import numpy as np
from PIL import Image, ImageFilter
from collections import deque

src, out = sys.argv[1], sys.argv[2]
base = Image.open(src + '/base.jpg').convert('RGB')
B = np.asarray(base).astype(np.float32)
H, W = B.shape[:2]

def gray(a): return a.mean(2)

def shift_of(v, box):
    """Integer (dx, dy) that best aligns variant v to the base inside box."""
    x0, y0, x1, y1 = box
    a = gray(B)[y0:y1, x0:x1]; b = gray(v)[y0:y1, x0:x1]
    a = a - a.mean(); b = b - b.mean()
    c = np.fft.irfft2(np.fft.rfft2(a) * np.conj(np.fft.rfft2(b)), a.shape)
    dy, dx = np.unravel_index(np.argmax(c), c.shape)
    if dy > a.shape[0] // 2: dy -= a.shape[0]
    if dx > a.shape[1] // 2: dx -= a.shape[1]
    return int(dx), int(dy)

EYES = (372, 128, 520, 186)
# The drawn mouths are large for this face, so they are scaled down around their centre.
MOUTH_SCALE = 0.72
MOUTH_CORE = (410, 180, 486, 224)
MOUTH_CENTER = (447, 199)


def shrink_mouth(v):
    """Returns the variant with its open mouth redrawn smaller on plain skin."""
    x0, y0, x1, y1 = MOUTH_CORE
    core = v[y0:y1, x0:x1]
    changed = np.abs(core - B[y0:y1, x0:x1]).max(2) > 40
    # Keep only what is connected to the middle of the mouth: the chin line also differs between
    # the drawings, and it must stay where it is.
    keep = np.zeros_like(changed)
    cy, cx = MOUTH_CENTER[1] - y0, MOUTH_CENTER[0] - x0
    todo = [(y, x) for y in range(cy - 7, cy + 8) for x in range(cx - 12, cx + 13) if changed[y, x]]
    for y, x in todo:
        keep[y, x] = True
    while todo:
        y, x = todo.pop()
        for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
            if 0 <= ny < keep.shape[0] and 0 <= nx < keep.shape[1] and changed[ny, nx] and not keep[ny, nx]:
                keep[ny, nx] = True
                todo.append((ny, nx))
    changed = keep
    if not changed.any():
        return v
    grow = lambda m, n: np.asarray(Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(n))) > 0
    soft = lambda m, r: np.asarray(Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r))).astype(np.float32)[..., None] / 255
    # skin colour: what surrounds the mouth, lines excluded
    around = core[~grow(changed, 9)]
    skin = np.median(around[around.min(1) > 170], 0)
    ys, xs = np.nonzero(changed)
    bx0, bx1, by0, by1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    cut = np.dstack([core, soft(grow(changed, 5), 1.2)[..., 0] * 255])[by0:by1, bx0:bx1]
    small = Image.fromarray(cut.astype(np.uint8)).resize(
        (max(1, round((bx1 - bx0) * MOUTH_SCALE)), max(1, round((by1 - by0) * MOUTH_SCALE))), Image.LANCZOS)
    wipe = soft(grow(changed, 9), 2.0)
    plain = core * (1 - wipe) + skin * wipe
    canvas = Image.fromarray(np.dstack([plain, np.full(plain.shape[:2], 255)]).astype(np.uint8))
    canvas.alpha_composite(small, (round((bx0 + bx1 - small.width) / 2), round((by0 + by1 - small.height) / 2)))
    out = v.copy()
    out[y0:y1, x0:x1] = np.asarray(canvas)[..., :3]
    return out
MOUTH = (392, 176, 504, 240)
meta = {'width': W, 'height': H, 'parts': {}}
for name, region in (('blink', EYES), ('happy', EYES), ('a', MOUTH), ('i', MOUTH), ('u', MOUTH), ('e', MOUTH), ('o', MOUTH)):
    v = np.asarray(Image.open(f'{src}/{name}.jpg').convert('RGB').resize((W, H))).astype(np.float32)
    dx, dy = shift_of(v, (330, 90, 586, 346))
    v = np.roll(v, (dy, dx), (0, 1))
    if region is MOUTH:
        v = shrink_mouth(v)
    x0, y0, x1, y1 = region
    diff = np.abs(v - B).max(2)[y0:y1, x0:x1]
    m = Image.fromarray(((diff > 26) * 255).astype(np.uint8))
    m = m.filter(ImageFilter.MaxFilter(13)).filter(ImageFilter.GaussianBlur(3.5))
    a = np.asarray(m).astype(np.float32) / 255
    a = np.clip(a * 1.6, 0, 1)
    # fade to zero at the rectangle border so no seams can appear
    yy, xx = np.mgrid[0:y1 - y0, 0:x1 - x0]
    edge = np.minimum.reduce([xx, yy, x1 - x0 - 1 - xx, y1 - y0 - 1 - yy]) / 8.0
    a = a * np.clip(edge, 0, 1)
    rgba = np.dstack([v[y0:y1, x0:x1], a * 255]).astype(np.uint8)
    Image.fromarray(rgba).save(f'{out}/{name}.png')
    meta['parts'][name] = {'x': x0, 'y': y0, 'w': x1 - x0, 'h': y1 - y0}
    print(name, 'shift', dx, dy, 'coverage', round(float(a.mean()), 3))

# background removal: flood fill from the border over near-background colours
bg = np.median(np.concatenate([B[:8].reshape(-1, 3), B[:, :8].reshape(-1, 3)]), 0)
near = np.abs(B - bg).max(2) < 22
seen = np.zeros((H, W), bool)
dq = deque()
for x in range(W):
    for y in (0, H - 1):
        if near[y, x]: seen[y, x] = True; dq.append((y, x))
for y in range(H):
    for x in (0, W - 1):
        if near[y, x] and not seen[y, x]: seen[y, x] = True; dq.append((y, x))
while dq:
    y, x = dq.popleft()
    for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
        if 0 <= ny < H and 0 <= nx < W and near[ny, nx] and not seen[ny, nx]:
            seen[ny, nx] = True; dq.append((ny, nx))
alpha = Image.fromarray(((~seen) * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(1.1))
Image.fromarray(np.dstack([B, np.asarray(alpha)]).astype(np.uint8)).save(f'{out}/base.png')
json.dump(meta, open(f'{out}/meta.json', 'w'), indent=1)
print('bg', bg, 'opaque fraction', round(float((~seen).mean()), 3))
