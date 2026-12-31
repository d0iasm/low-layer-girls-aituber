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
# The closed mouth of the base illustration. The page draws the mouth itself, as one shape that
# opens from this line, so the line is covered with skin and its place is recorded.
MOUTH = {'x': 448.5, 'y': 195.0, 'halfWidth': 14.5, 'sag': 3.4}
MOUTH_BOX = (424, 186, 474, 208)
meta = {'width': W, 'height': H, 'parts': {}}
for name, region in (('blink', EYES), ('happy', EYES)):
    v = np.asarray(Image.open(f'{src}/{name}.jpg').convert('RGB').resize((W, H))).astype(np.float32)
    dx, dy = shift_of(v, (330, 90, 586, 346))
    v = np.roll(v, (dy, dx), (0, 1))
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

# skin over the closed mouth line
x0, y0, x1, y1 = MOUTH_BOX
box = B[y0:y1, x0:x1]
skin = np.median(box.reshape(-1, 3), 0)
line = Image.fromarray(((np.abs(box - skin).max(2) > 18) * 255).astype(np.uint8))
cover = np.asarray(line.filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.GaussianBlur(1.5))).astype(np.float32)
cover = np.clip(cover * 1.8, 0, 255)
Image.fromarray(np.dstack([np.broadcast_to(skin, box.shape), cover]).astype(np.uint8)).save(f'{out}/nomouth.png')
meta['parts']['nomouth'] = {'x': x0, 'y': y0, 'w': x1 - x0, 'h': y1 - y0}
meta['mouth'] = MOUTH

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
# Background also shows through gaps the flood cannot reach, such as between the hair and the
# neck: enclosed patches of the background colour that are large enough not to be highlights.
inner = (np.abs(B - bg).max(2) < 12) & ~seen
done = np.zeros((H, W), bool)
for sy, sx in zip(*np.nonzero(inner)):
    if done[sy, sx]:
        continue
    patch = [(sy, sx)]
    done[sy, sx] = True
    i = 0
    while i < len(patch):
        y, x = patch[i]
        i += 1
        for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
            if 0 <= ny < H and 0 <= nx < W and inner[ny, nx] and not done[ny, nx]:
                done[ny, nx] = True
                patch.append((ny, nx))
    if len(patch) >= 40:
        print('enclosed background patch', len(patch), 'px at', patch[0][::-1])
        for y, x in patch:
            seen[y, x] = True
alpha = Image.fromarray(((~seen) * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(1.1))
Image.fromarray(np.dstack([B, np.asarray(alpha)]).astype(np.uint8)).save(f'{out}/base.png')
json.dump(meta, open(f'{out}/meta.json', 'w'), indent=1)
print('bg', bg, 'opaque fraction', round(float((~seen).mean()), 3))
