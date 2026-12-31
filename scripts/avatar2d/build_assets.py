#!/usr/bin/env python3
"""Cut the illustration and its variants into the parts of the 2D avatar.

The source folder holds base.jpg and the variants drawn from it by generate_variants.cjs:
blink.jpg, happy.jpg (eyes), nohead.jpg (the body without the head), bald.jpg (the head without
hair), noarms.jpg (the headless body without arms), legs.jpg (the legs without clothes over them)
and armsup.jpg (both hands raised). All are the same size and line up pixel for pixel.

Places are given in the units of meta.json (896 x 1200); the pictures may be larger.
"""
import json, sys
import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

# usage: build_assets.py <source folder> <output folder> [where to write the reassembled figure]
src, out = sys.argv[1], sys.argv[2]
LW, LH = 896, 1200
base = Image.open(src + '/base.jpg').convert('RGB')
W, H = base.size
K = W / LW
B = np.asarray(base).astype(np.float32)

def load(name):
    return np.asarray(Image.open(f'{src}/{name}.jpg').convert('RGB').resize((W, H))).astype(np.float32)

def px(v):
    return int(round(v * K))

def gray(a): return a.mean(2)

def shift_of(v, box):
    """Integer (dx, dy) that best aligns variant v to the base inside box (logical units)."""
    x0, y0, x1, y1 = [px(c) for c in box]
    a = gray(B)[y0:y1, x0:x1]; b = gray(v)[y0:y1, x0:x1]
    a = a - a.mean(); b = b - b.mean()
    c = np.fft.irfft2(np.fft.rfft2(a) * np.conj(np.fft.rfft2(b)), a.shape)
    dy, dx = np.unravel_index(np.argmax(c), c.shape)
    if dy > a.shape[0] // 2: dy -= a.shape[0]
    if dx > a.shape[1] // 2: dx -= a.shape[1]
    return int(dx), int(dy)

def aligned(name, box):
    v = load(name)
    dx, dy = shift_of(v, box)
    print(name, 'shift', dx, dy)
    return np.roll(v, (dy, dx), (0, 1))

def cutout(picture):
    """True where a picture on the plain background shows the figure."""
    bg = np.median(np.concatenate([picture[:8].reshape(-1, 3), picture[:, :8].reshape(-1, 3)]), 0)
    near = np.abs(picture - bg).max(2) < 22
    labels, _ = ndimage.label(near)
    border = np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))
    seen = np.isin(labels, border[border > 0])
    # Background also shows through gaps the border cannot reach, such as between the hair and the
    # neck: enclosed patches of the background colour that are large enough not to be highlights.
    inner = (np.abs(picture - bg).max(2) < 12) & ~seen
    labels, count = ndimage.label(inner)
    sizes = ndimage.sum(inner, labels, range(1, count + 1))
    seen |= np.isin(labels, 1 + np.nonzero(sizes >= 40 * K * K)[0])
    return ~seen

def soft(mask, grow=0.0, blur=1.0):
    """A mask as opacity, grown or shrunk by `grow` logical pixels and feathered."""
    r = int(round(abs(grow) * K))
    if grow > 0: mask = ndimage.binary_dilation(mask, iterations=r)
    if grow < 0: mask = ndimage.binary_erosion(mask, iterations=r)
    return ndimage.gaussian_filter(mask.astype(np.float32), blur * K * 0.7)

def close(mask, r): return ndimage.binary_closing(mask, iterations=px(r), border_value=0)
def open_(mask, r): return ndimage.binary_opening(mask, iterations=px(r))
def largest(mask, count=1):
    labels, n = ndimage.label(mask)
    sizes = ndimage.sum(mask, labels, range(1, n + 1))
    keep = 1 + np.argsort(sizes)[::-1][:count]
    return np.isin(labels, keep)

def differs(a, b, threshold=30):
    return np.abs(a - b).max(2) > threshold

def defringe(picture, alpha):
    """Takes the background out of the rim of a part.

    Where a part meets the plain background, the pixels of its rim are a mix of the two, which
    shows as a pale line on any other background. Those pixels get the colour of the nearest
    pixel that is safely inside the part instead (usually its outline).
    """
    solid = alpha > 0.5
    inside = ndimage.binary_erosion(solid, iterations=max(1, px(1.5)))
    if not inside.any():
        return picture
    _, (iy, ix) = ndimage.distance_transform_edt(~inside, return_indices=True)
    nearest = picture[iy, ix]
    rim = (alpha > 0) & ~inside
    # only where the rim is paler than the part, so that light details at an edge stay
    paler = picture.sum(2) > nearest.sum(2) + 24
    out = picture.copy()
    out[rim & paler] = nearest[rim & paler]
    return out

def save(name, picture, alpha):
    alpha = np.clip(alpha, 0, 1)
    picture = defringe(picture, alpha)
    # nothing is kept where the part is not, so that the files stay small
    picture = np.where(alpha[..., None] > 0, picture, 0)
    Image.fromarray(np.dstack([picture, alpha * 255]).astype(np.uint8)).save(f'{out}/{name}.png', optimize=True)
    print(name, 'covers', round(float(alpha.mean()), 3))

meta = {'width': LW, 'height': LH, 'parts': {}}

# --- eyes -----------------------------------------------------------------------------------
EYES = (372, 128, 520, 186)
for name in ('blink', 'happy'):
    v = aligned(name, (330, 90, 586, 346))
    x0, y0, x1, y1 = [px(c) for c in EYES]
    diff = np.abs(v - B).max(2)[y0:y1, x0:x1]
    a = ndimage.gaussian_filter(ndimage.binary_dilation(diff > 26, iterations=px(6)).astype(np.float32), 3.5 * K * 0.7)
    a = np.clip(a * 1.6, 0, 1)
    # fade to zero at the rectangle border so no seams can appear
    yy, xx = np.mgrid[0:y1 - y0, 0:x1 - x0]
    edge = np.minimum.reduce([xx, yy, x1 - x0 - 1 - xx, y1 - y0 - 1 - yy]) / (8.0 * K)
    a = a * np.clip(edge, 0, 1)
    Image.fromarray(np.dstack([v[y0:y1, x0:x1], a * 255]).astype(np.uint8)).save(f'{out}/{name}.png')
    meta['parts'][name] = {'x': EYES[0], 'y': EYES[1], 'w': EYES[2] - EYES[0], 'h': EYES[3] - EYES[1]}

# --- mouth ----------------------------------------------------------------------------------
# The closed mouth of the illustration. The page draws the mouth itself, as one shape that opens
# from this line, so the line is covered with skin and its place is recorded.
MOUTH = {'x': 448.5, 'y': 195.0, 'halfWidth': 14.5, 'sag': 3.4}
MOUTH_BOX = (424, 186, 474, 208)
x0, y0, x1, y1 = [px(c) for c in MOUTH_BOX]
box = B[y0:y1, x0:x1]
skin = np.median(box.reshape(-1, 3), 0)
line = np.abs(box - skin).max(2) > 18
cover = ndimage.gaussian_filter(ndimage.binary_dilation(line, iterations=px(3)).astype(np.float32), 1.5 * K * 0.7)
Image.fromarray(np.dstack([np.broadcast_to(skin, box.shape), np.clip(cover * 1.8, 0, 1) * 255]).astype(np.uint8)).save(f'{out}/nomouth.png')
meta['parts']['nomouth'] = {'x': MOUTH_BOX[0], 'y': MOUTH_BOX[1], 'w': MOUTH_BOX[2] - MOUTH_BOX[0], 'h': MOUTH_BOX[3] - MOUTH_BOX[1]}
meta['mouth'] = MOUTH

# --- the figure, part by part -----------------------------------------------------------------
BODY_BOX = (250, 300, 646, 700)
nohead = aligned('nohead', BODY_BOX)
bald = aligned('bald', BODY_BOX)
noarms = aligned('noarms', (330, 300, 566, 700))
legs = aligned('legs', (330, 760, 566, 1180))
armsup = aligned('armsup', (380, 330, 516, 700))
figure = cutout(B)
ys, xs = np.mgrid[0:H, 0:W]
ly, lx = ys / K, xs / K

# The head: what the headless picture changed above the shoulders. The face keeps the skin of the
# neck behind it, so the changed region has holes that are closed here; the hood, which is drawn a
# little differently without the head, is not part of it.
HEAD_BOTTOM = 300
changed = differs(B, nohead) & (ly < HEAD_BOTTOM)
head = ndimage.binary_fill_holes(close(changed, 3))
hood = (B.sum(2) > 520) & (B[..., 2] - B[..., 0] > 40) & (ly >= 205)
head = open_(head & ~hood, 2)
labels, _ = ndimage.label(head)
head = labels == labels[px(100), px(447)]
head_wide = ndimage.binary_dilation(head, iterations=px(6))

# The hair (with the clip) is what the hairless picture removed; the face is the hairless head.
# The hairless picture also redraws the eyes a little, so only what has the colours of the hair
# (navy with lighter streaks) or of the clip (white, at its place) counts as hair.
navy = (B[..., 2] - B[..., 0] > 25) & (B.sum(2) < 480)
clip = (B.sum(2) > 520) & (lx > 366) & (lx < 412) & (ly > 88) & (ly < 126)
hair = close(differs(B, bald) & head & (navy | clip), 1.5)
hair = largest(open_(hair, 1), 3)
# Between the strands the background shows. Closing the mask has covered those gaps, and they are
# too thin or too blurred for the cut-out to find, so they are taken out here by their colour:
# pale and not blue, unlike the hair, its streaks of light (which are blue) and the clip.
pale = (B.sum(2) > 430) & (B[..., 2] - B[..., 0] < 28)
gaps = hair & pale & ~ndimage.binary_dilation(clip, iterations=px(3))
hair &= ~ndimage.binary_dilation(gaps, iterations=px(1))
bald_head = ndimage.binary_fill_holes(close(differs(bald, nohead) & (ly < HEAD_BOTTOM), 3)) & ~((bald.sum(2) > 520) & (bald[..., 2] - bald[..., 0] > 40) & (ly >= 205))
bald_head = open_(bald_head, 2)
labels, _ = ndimage.label(bald_head)
bald_head = labels == labels[px(170), px(447)]
# the neck belongs to the body
bald_head &= ly < 231
# under the hair the face is the hairless drawing; elsewhere it is the original, so that the eye
# and mouth parts fit it exactly
under_hair = soft(hair, 3, 2.0)[..., None]
face_picture = B * (1 - under_hair) + bald * under_hair
save('face', face_picture, soft(bald_head, 0, 0.8) * cutout(bald))
save('hair', B, soft(hair, 0, 0.6) * figure)

# The legs: the picture without clothes over them. The body: the armless, headless picture
# without what belongs to the legs.
leg_mask = cutout(legs)
save('legs', legs, soft(leg_mask, 0, 0.8))
clothes = open_(close(differs(noarms, legs, 24), 2), 2)
body_mask = ndimage.binary_fill_holes(largest(cutout(noarms) & clothes))
# The armless picture draws the sides of the body narrower than they are. The picture with raised
# hands shows them as they are, so between the armpits the body is taken from it; the armless
# picture stays under the head and at the shoulders, where a lowered arm would otherwise open a gap.
ARMPIT = {'x': 322, 'y': 400, 'top': 250}
shown_up = cutout(armsup)
between = (lx >= ARMPIT['x']) & (lx <= LW - ARMPIT['x']) & (ly > ARMPIT['top'])
torso = shown_up & open_(close(differs(armsup, legs, 24), 2), 2) & between & ~head_wide
torso = ndimage.binary_fill_holes(largest(torso))
# above the armpits the body keeps the outline of the shoulders it has with the arms down
torso &= figure | (ly >= ARMPIT['y'])
mix = soft(torso, -1, 1.0)[..., None]
body_picture = noarms * (1 - mix) + armsup * mix
body_mask = (body_mask & (figure | shown_up)) | torso
save('body', body_picture, soft(body_mask, 0, 0.8))

# The arms as they hang: what the original has beside this body. The arms raised: what the
# picture with raised hands has outside the armpits, with a strip that reaches into the shoulder
# so that the sleeve still covers the body when the arm comes down a little.
side = np.abs(lx - LW / 2) > 83
down = figure & ~head_wide & side & differs(B, body_picture) & ~(body_mask & ~differs(B, body_picture, 18))
down = largest(open_(ndimage.binary_fill_holes(close(down, 2)), 4), 2)
down = ndimage.binary_dilation(down, iterations=px(1.5)) & figure & ~head_wide
save('arms', B, soft(down, 0, 0.8))
outside = np.minimum(lx, LW - lx)
reach = np.clip((ARMPIT['x'] + 46 - outside) / 24, 0, 1)
up = shown_up & ~head_wide & (((outside < ARMPIT['x']) & (ly < ARMPIT['y'] + 8)) | ((reach > 0) & (ly < ARMPIT['y'] - 4)))
up = largest(open_(up, 2), 2)
save('armsup', armsup, soft(up, 0, 0.8) * np.where(outside < ARMPIT['x'], 1, reach))

# How well the parts put together give back the original.
def over(under, name):
    part = np.asarray(Image.open(f'{out}/{name}.png')).astype(np.float32)
    a = part[..., 3:] / 255
    return under * (1 - a) + part[..., :3] * a
bg = np.median(B[:8].reshape(-1, 3), 0)
whole = np.broadcast_to(bg, B.shape)
for name in ('legs', 'body', 'arms', 'face', 'hair'):
    whole = over(whole, name)
error = np.abs(whole - B).max(2)
if len(sys.argv) > 3:
    Image.fromarray(whole.astype(np.uint8)).save(sys.argv[3], quality=92)
print('assembled against the original: mean difference', round(float(error.mean()), 2), 'of 255,', round(float((error > 40).mean() * 100), 3), '% of pixels differ by more than 40')
json.dump(meta, open(f'{out}/meta.json', 'w'), indent=1)
