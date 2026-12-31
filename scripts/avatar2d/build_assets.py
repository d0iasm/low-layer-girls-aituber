#!/usr/bin/env python3
"""Cut the T-pose illustration and its variants into the parts of the 2D avatar.

The source folder holds base.jpg (the front view in a T-pose on a plain background) and the
variants drawn from it by generate_variants.cjs: blink.jpg, happy.jpg (eyes), nohead.jpg (the
body without the head), bald.jpg (the head without hair), noarms.jpg (the headless body without
arms), legs.jpg (the legs without clothes over them) and stand.jpg (the same figure standing at
ease, with the arms let down). All are the same size and line up pixel for pixel.

Each part is written as its own picture, cut to its own box. meta.json says where each box is and
where the joints are, in units of a 1024 x 1024 canvas; the pictures have more pixels than that.
"""
import json, sys
import numpy as np
from PIL import Image
from scipy import ndimage

# usage: build_assets.py <source folder> <output folder> [where to write the reassembled figure]
src, out = sys.argv[1], sys.argv[2]
UNITS = 1024
# The part of the canvas the figure is in; nothing outside it is read.
CROP = (120, 40, 890, 960)
CENTER = 505

full = Image.open(src + '/base.jpg').convert('RGB')
K = full.size[0] / UNITS

def px(v):
    return int(round(v * K))

BOX = tuple(px(c) for c in CROP)

def load(name):
    picture = Image.open(f'{src}/{name}.jpg').convert('RGB')
    if picture.size != full.size:
        picture = picture.resize(full.size)
    return np.asarray(picture.crop(BOX)).astype(np.float32)

B = load('base')
H, W = B.shape[:2]
ys, xs = np.mgrid[0:H, 0:W]
lx = (xs + BOX[0]) / K
ly = (ys + BOX[1]) / K
side = np.abs(lx - CENTER)
# the colour of the background, from the rim of the whole picture
rim = np.asarray(full).astype(np.float32)
BG = np.median(np.concatenate([rim[:16].reshape(-1, 3), rim[:, :16].reshape(-1, 3)]), 0)
del rim

def window(box):
    """Slices of the arrays for a box in canvas units."""
    x0, y0, x1, y1 = [px(c) for c in box]
    return slice(y0 - BOX[1], y1 - BOX[1]), slice(x0 - BOX[0], x1 - BOX[0])

def shift_of(v, box):
    """Whole pixels (dx, dy) by which a variant is off the base inside a box."""
    w = window(box)
    a = B.mean(2)[w]; b = v.mean(2)[w]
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
    return np.roll(v, (dy, dx), (0, 1)) if (dx or dy) else v

def cutout(picture):
    """True where a picture on the plain background shows the figure."""
    distance = np.abs(picture - BG).max(2)
    near = distance < 20
    labels, _ = ndimage.label(near)
    border = np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]]))
    seen = np.isin(labels, border[border > 0])
    # Background also shows through gaps the border cannot reach, such as between the legs:
    # enclosed patches of the background colour that are large enough not to be highlights.
    inner = (distance < 12) & ~seen
    labels, count = ndimage.label(inner)
    sizes = ndimage.sum(inner, labels, range(1, count + 1))
    seen |= np.isin(labels, 1 + np.nonzero(sizes >= 12 * K * K)[0])
    return ~seen

def soft(mask, grow=0.0, blur=0.6):
    """A mask as opacity, grown or shrunk by `grow` units and feathered."""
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
    inside = ndimage.binary_erosion(solid, iterations=max(1, px(0.8)))
    if not inside.any():
        return picture
    _, (iy, ix) = ndimage.distance_transform_edt(~inside, return_indices=True)
    nearest = picture[iy, ix]
    edge = (alpha > 0) & ~inside
    # only where the rim is paler than the part, so that light details at an edge stay
    paler = picture.sum(2) > nearest.sum(2) + 24
    result = picture.copy()
    result[edge & paler] = nearest[edge & paler]
    return result

meta = {'width': UNITS, 'height': UNITS, 'scale': K, 'parts': {}}
whole = {}

def save(name, picture, alpha, pad=3):
    """Writes a part, cut to the box of what it shows, and notes the box."""
    alpha = np.clip(alpha, 0, 1)
    alpha[alpha < 0.012] = 0
    picture = defringe(picture, alpha)
    rows = np.nonzero(alpha.max(1) > 0)[0]
    cols = np.nonzero(alpha.max(0) > 0)[0]
    y0, y1 = max(0, rows[0] - px(pad)), min(H, rows[-1] + 1 + px(pad))
    x0, x1 = max(0, cols[0] - px(pad)), min(W, cols[-1] + 1 + px(pad))
    a = alpha[y0:y1, x0:x1]
    # nothing is kept where the part is not, so that the files stay small
    rgb = np.where(a[..., None] > 0, picture[y0:y1, x0:x1], 0)
    Image.fromarray(np.dstack([rgb, a * 255]).astype(np.uint8)).save(f'{out}/{name}.png', optimize=True)
    meta['parts'][name] = {'x': (x0 + BOX[0]) / K, 'y': (y0 + BOX[1]) / K, 'w': (x1 - x0) / K, 'h': (y1 - y0) / K}
    whole[name] = (picture, alpha)
    print(name, 'box', [round(v, 1) for v in meta['parts'][name].values()], f'{x1 - x0}x{y1 - y0} px')

def patch(name, picture, alpha, box):
    w = window(box)
    Image.fromarray(np.dstack([picture[w], np.clip(alpha, 0, 1) * 255]).astype(np.uint8)).save(f'{out}/{name}.png', optimize=True)
    meta['parts'][name] = {'x': box[0], 'y': box[1], 'w': box[2] - box[0], 'h': box[3] - box[1]}

# --- mouth ----------------------------------------------------------------------------------
# The closed mouth of the illustration. The page draws the mouth itself, as one shape that opens
# from this line, so the line is covered with skin and its place is recorded.
MOUTH = {'x': 504.0, 'y': 176.2, 'halfWidth': 11.5, 'sag': 2.6}
MOUTH_BOX = (484, 167, 524, 187)
w = window(MOUTH_BOX)
skin = np.median(B[w].reshape(-1, 3), 0)
line = np.abs(B[w] - skin).max(2) > 18
cover = ndimage.gaussian_filter(ndimage.binary_dilation(line, iterations=px(2)).astype(np.float32), 1.0 * K * 0.7)
patch('nomouth', np.broadcast_to(skin, B.shape), np.clip(cover * 1.8, 0, 1), MOUTH_BOX)
meta['mouth'] = MOUTH

HEAD_AREA = (410, 44, 600, 240)
# --- the figure, part by part -----------------------------------------------------------------
figure = cutout(B)
TORSO_AREA = (420, 240, 590, 520)
nohead = aligned('nohead', TORSO_AREA)
bald = aligned('bald', TORSO_AREA)

# The head without hair: what the headless picture does not have above the collar. The hood is
# drawn a little differently without the head and is not part of it; the neck belongs to the body.
JAW = 204
hood = lambda p: (p.sum(2) > 520) & (p[..., 2] - p[..., 0] > 40) & (ly >= 186)
head = ndimage.binary_fill_holes(close(differs(bald, nohead) & (ly < 232) & (side < 110), 2))
head = open_(head & ~hood(bald), 1.5)
labels, _ = ndimage.label(head)
head = (labels == labels[window((CENTER, 150, CENTER + 1, 151))][0, 0]) & (ly < JAW)
# beside the jaw only skin and its outline belong to the head, not the shadow inside the hood
skin_of = lambda p: (p[..., 0] > 190) & (p[..., 0] > p[..., 2])
head &= (ly < 178) | ndimage.binary_dilation(skin_of(bald), iterations=px(1.2))
head = largest(open_(head, 1))

# The hair (with the clip) is what the hairless picture removed. That picture also redraws the
# eyes a little, so only what has the colours of the hair (navy with lighter streaks) or of the
# clip (white, at its place) counts as hair.
navy = (B[..., 2] - B[..., 0] > 22) & (B.sum(2) < 480)
clip = (B.sum(2) > 500) & (lx > 440) & (lx < 480) & (ly > 102) & (ly < 128)
# where there was hair, the hairless picture shows skin, the hood or the background, all of them light
uncovered = bald.sum(2) > 520
hair = close(differs(B, bald) & uncovered & (ly < 236) & (side < 110) & (navy | clip), 1)
hair = largest(open_(hair, 0.6), 3)
# Between the strands the background shows. Closing the mask has covered those gaps, and they are
# too thin or too blurred for the cut-out to find, so they are taken out here by their colour.
gaps = hair & (np.abs(B - BG).max(2) < 30) & ~ndimage.binary_dilation(clip, iterations=px(2))
hair &= ~ndimage.binary_dilation(gaps, iterations=px(0.5))
# a hole of a few pixels is a speck of light on a strand, not a gap
holes = ndimage.binary_fill_holes(hair) & ~hair
labels, count = ndimage.label(holes)
sizes = ndimage.sum(holes, labels, range(1, count + 1))
hair |= np.isin(labels, 1 + np.nonzero(sizes < 5 * K * K)[0])
# under the hair the face is the hairless drawing; elsewhere it is the original, so that the eye
# and mouth parts fit it exactly
under_hair = soft(hair, 2, 1.2)[..., None]
save('face', B * (1 - under_hair) + bald * under_hair, soft(head, 0, 0.5) * cutout(bald))
save('hair', B, soft(hair, 0, 0.4) * figure)
del nohead, bald, under_hair

# --- eyes -----------------------------------------------------------------------------------
EYES = (452, 116, 558, 168)
EYE = {'x': 22.5, 'y': 147, 'rx': 25, 'ry': 19}
reach = np.hypot((side - EYE['x']) / EYE['rx'], (ly - EYE['y']) / EYE['ry'])
near_eyes = np.clip((1 - reach) * 4, 0, 1)
over_eyes = soft(hair, 0.5, 0.4)
for name in ('blink', 'happy'):
    v = aligned(name, HEAD_AREA)
    w = window(EYES)
    diff = np.abs(v - B).max(2)[w]
    a = ndimage.gaussian_filter(ndimage.binary_dilation(diff > 26, iterations=px(3)).astype(np.float32), 1.8 * K * 0.7)
    a = np.clip(a * 1.6, 0, 1)
    # fade to nothing at the border of the box so that no seam can appear
    yy, xx = np.mgrid[0:a.shape[0], 0:a.shape[1]]
    edge = np.minimum.reduce([xx, yy, a.shape[1] - 1 - xx, a.shape[0] - 1 - yy]) / (4.0 * K)
    # only the eyes themselves, and nothing of the hair that the variant drew again
    a = a * np.clip(edge, 0, 1) * near_eyes[w] * (1 - over_eyes[w])
    patch(name, v, a, EYES)
    del v


# The legs: the picture without clothes over them. The body: the armless, headless picture
# without what belongs to the legs.
noarms = aligned('noarms', (440, 330, 570, 520))
legs = aligned('legs', (420, 620, 590, 930))
# the background of this picture is uneven beside the thighs; nothing of the legs is that light
# above the shoes
leg_mask = cutout(legs) & (ly > 440) & ((legs.sum(2) < 560) | (ly > 880))
leg_mask = open_(leg_mask, 1)
save('legs', legs, soft(largest(leg_mask), 0, 0.5))
clothes = open_(close(differs(noarms, legs, 24) & (ly < 580), 1.5), 1.5)
body_mask = ndimage.binary_fill_holes(largest(cutout(noarms) & clothes))
del legs
# The standing picture: the arms hang, and the shoulders of the hoodie slope down into the sleeves.
# The body without arms is drawn with shoulders that end in round caps; nothing of them may show
# outside the outline the figure has when it stands, so the body is kept inside that outline
# there (held-out arms cover the same place).
stand = aligned('stand', (450, 330, 560, 500))
standing = cutout(stand)
body_mask &= standing | (ly > 340) | (side < 60)
save('body', noarms, soft(body_mask, 0, 0.5))

# The arms, as they are held out: everything beside the body at the height of the sleeves. The
# root of a sleeve fades out over the shoulder, so that it covers the shoulder of the body
# however the arm is turned.
ARMPIT = {'side': 87, 'y': 317}
ROOT = (62, 86)
arm = figure & (ly > 226) & (ly < 336) & (side > ROOT[0]) & ((side > ARMPIT['side']) | (ly < ARMPIT['y']))
arm &= ~ndimage.binary_dilation(hair | head, iterations=px(2))
fade = np.clip((side - ROOT[0]) / (ROOT[1] - ROOT[0]), 0, 1)
for name, half in (('armr', lx < CENTER), ('arml', lx > CENTER)):
    save(name, B, soft(largest(arm & half), 0, 0.5) * fade)

# The arms as they hang, from the standing picture: everything outside the seam where a sleeve
# meets the body, which runs from beside the hood down to the cuff.
SEAM = [(226, 74), (262, 77), (400, 87), (480, 92), (502, 92), (600, 92)]
seam = np.interp(ly, [y for y, _ in SEAM], [x for _, x in SEAM])
hanging = standing & (ly > 226) & (ly < 600) & (side > seam - 3)
hanging &= ~ndimage.binary_dilation(hair | head, iterations=px(2))
for name, half in (('armrd', lx < CENTER), ('armld', lx > CENTER)):
    save(name, stand, soft(largest(hanging & half), 0, 0.5))

# Joints, measured on the illustration, and how wide a sleeve is across the arm. `armr` is the avatar's own right arm, on the left of the
# picture; the other arm is its mirror image about the centre line.
meta['rig'] = {
    'center': CENTER,
    'feet': 940,
    'neck': {'x': CENTER, 'y': 232, 'top': 188, 'halfWidth': 19},
    'face': {'x': CENTER, 'y': 150, 'rx': 78, 'up': 98, 'down': 52},
    'chin': {'x': CENTER, 'y': 193, 'rx': 30, 'ry': 15, 'top': 180},
    'chest': {'x': CENTER, 'y': 285},
    'hem': 510,
    'arm': {'shoulder': [430, 276], 'elbow': [312, 280], 'wrist': [192, 284], 'tip': [136, 287], 'width': 70},
    # the same joints in the drawing of the arm as it hangs
    'armDown': {'shoulder': [413, 264], 'elbow': [390, 385], 'wrist': [391, 508], 'tip': [391, 570], 'width': 54},
}

# How well the parts put together give back the original.
result = np.broadcast_to(BG, B.shape).copy()
for name in ('legs', 'body', 'armr', 'arml', 'face', 'hair'):
    picture, alpha = whole[name]
    result = result * (1 - alpha[..., None]) + picture * alpha[..., None]
error = np.abs(result - B).max(2)
if len(sys.argv) > 3:
    Image.fromarray(result.astype(np.uint8)).save(sys.argv[3], quality=92)
print('assembled against the original: mean difference', round(float(error.mean()), 2), 'of 255,', round(float((error > 40).mean() * 100), 3), '% of pixels differ by more than 40')
# The standing figure, which is what the avatar looks like at rest.
if len(sys.argv) > 3:
    result = np.broadcast_to(BG, B.shape).copy()
    for name in ('legs', 'body', 'armrd', 'armld', 'face', 'hair'):
        picture, alpha = whole[name]
        result = result * (1 - alpha[..., None]) + picture * alpha[..., None]
    Image.fromarray(result.astype(np.uint8)).save(sys.argv[3].replace('.jpg', '-standing.jpg'), quality=92)
    error = np.abs(result - stand).max(2)
    print('standing figure against its picture: mean difference', round(float(error.mean()), 2), 'of 255,', round(float((error > 40).mean() * 100), 3), '% of pixels differ by more than 40')
json.dump(meta, open(f'{out}/meta.json', 'w'), indent=1)
