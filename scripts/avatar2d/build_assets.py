#!/usr/bin/env python3
"""Cut the base illustration and its expression variants into aligned parts.

The source folder holds base.jpg, blink.jpg, happy.jpg and nohead.jpg (see generate_variants.cjs)."""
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

def cutout(picture):
    """Opacity of a picture on the plain background: 0 where the background shows."""
    bg = np.median(np.concatenate([picture[:8].reshape(-1, 3), picture[:, :8].reshape(-1, 3)]), 0)
    near = np.abs(picture - bg).max(2) < 22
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
    inner = (np.abs(picture - bg).max(2) < 12) & ~seen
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
            for y, x in patch:
                seen[y, x] = True
    alpha = Image.fromarray(((~seen) * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(1.1))
    return np.asarray(alpha).astype(np.float32) / 255

def soft(mask, grow=0, blur=1.0):
    image = Image.fromarray((mask * 255).astype(np.uint8))
    if grow > 0: image = image.filter(ImageFilter.MaxFilter(2 * grow + 1))
    if grow < 0: image = image.filter(ImageFilter.MinFilter(-2 * grow + 1))
    return np.asarray(image.filter(ImageFilter.GaussianBlur(blur))).astype(np.float32) / 255

def save(name, picture, alpha):
    Image.fromarray(np.dstack([picture, np.clip(alpha, 0, 1) * 255]).astype(np.uint8)).save(f'{out}/{name}.png')

# The figure is cut into parts that turn on joints, as a skeleton does: the head on the neck,
# the arms on the shoulders. nohead.jpg is the same illustration without the head; it supplies
# what the head and the hair hide (the neck, the hood, the shoulders).
N = np.asarray(Image.open(src + '/nohead.jpg').convert('RGB').resize((W, H))).astype(np.float32)
dx, dy = shift_of(N, (250, 300, 646, 700))
N = np.roll(N, (dy, dx), (0, 1))
print('nohead shift', dx, dy)
HEAD_BOTTOM = 300
changed = np.abs(B - N).max(2) > 30
changed[HEAD_BOTTOM:] = False
# the head is the changed region around the face, with its holes closed
closed = np.asarray(Image.fromarray((changed * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.MinFilter(7))) > 0
# everything the outside cannot reach belongs to the head (the face keeps the skin of the neck
# behind it, so it has not changed everywhere)
outside = np.zeros((H, W), bool)
dq = deque([(0, 0)])
outside[0, 0] = True
while dq:
    y, x = dq.popleft()
    for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
        if 0 <= ny < H and 0 <= nx < W and not closed[ny, nx] and not outside[ny, nx]:
            outside[ny, nx] = True; dq.append((ny, nx))
region = ~outside
# The hood is drawn a little differently without the head; it is not part of the head.
hood = (B.sum(2) > 520) & (B[..., 2] - B[..., 0] > 40)
hood[:205] = False
region &= ~hood
opened = np.asarray(Image.fromarray((region * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(5)).filter(ImageFilter.MaxFilter(5))) > 0
region = np.zeros((H, W), bool)
dq = deque([(100, 447)])
region[100, 447] = True
while dq:
    y, x = dq.popleft()
    for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
        if 0 <= ny < H and 0 <= nx < W and opened[ny, nx] and not region[ny, nx]:
            region[ny, nx] = True; dq.append((ny, nx))
base_alpha = cutout(B)
head = soft(region, 0, 0.8)
save('head', B, base_alpha * head)
# under the head: the picture without it, and the original everywhere else
under = soft(region, 4, 2.0)[..., None]
body = B * (1 - under) + N * under
body_alpha = cutout(body)

# The line where a sleeve lies against the body, down the picture's left side; the other side is
# its mirror image. Each row is snapped to the drawn line near it.
SEAM = [(296, 348), (300, 352), (340, 352), (380, 351), (420, 352), (460, 349), (500, 341), (540, 330), (560, 327), (580, 328), (597, 333), (606, 326)]
SEAM_END = 720
dark = B.sum(2)
arms = np.zeros((H, W), np.float32)
keep = np.ones((H, W), np.float32)
xs = np.arange(W)
seams = {}
for side in (-1, 1):
    line = []
    for y in range(SEAM[0][0], SEAM_END):
        guess = np.interp(y, [p[0] for p in SEAM], [p[1] for p in SEAM])
        if side > 0: guess = W - guess
        if y <= 590:
            lo = int(round(guess)) - 7
            guess = lo + int(np.argmin(dark[y, lo:lo + 15]))
        line.append(guess)
    # smooth the snapped line so that one stray dark pixel does not notch the cut
    line = np.convolve(np.pad(line, 4, mode='edge'), np.ones(9) / 9, mode='valid')
    seams[side] = line
    for y, x in zip(range(SEAM[0][0], SEAM_END), line):
        outward = (x - xs) * -side
        # both parts keep the drawn line: the sleeve its inner edge, the body its outer edge
        margin = 2.5 if y <= 590 else 0.5
        arms[y] = np.maximum(arms[y], np.clip(outward + margin, 0, 1))
        keep[y] = np.minimum(keep[y], np.clip(-outward + margin, 0, 1))
save('arms', B, base_alpha * arms)
save('body', body, body_alpha * keep)
meta['seam'] = {'top': SEAM[0][0], 'left': [round(float(v), 1) for v in seams[-1][::8]]}
json.dump(meta, open(f'{out}/meta.json', 'w'), indent=1)
print('head', round(float((base_alpha * head).mean()), 3), 'arms', round(float((base_alpha * arms).mean()), 3))
