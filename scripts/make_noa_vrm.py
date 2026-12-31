#!/usr/bin/env python3
"""Generate Noa's VRM 1.0 avatar (design A: navy bob + sky-blue hoodie) procedurally.

Usage: python3 make_noa_vrm.py out.vrm
Depends only on numpy and Pillow. The model faces +Z in T-pose (VRM 1.0).
"""
import io
import json
import math
import struct
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

rng = np.random.default_rng(7)


# ---------------------------------------------------------------- utilities
def smooth(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def srgb2lin(c):
    c = np.asarray(c, float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def rgb(h):
    h = h.lstrip('#')
    return [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]


# ---------------------------------------------------------------- skeleton
BONES = [
    ('hips', None, (0, 0.86, 0)),
    ('spine', 'hips', (0, 0.93, 0)),
    ('chest', 'spine', (0, 1.03, 0)),
    ('upperChest', 'chest', (0, 1.12, 0)),
    ('neck', 'upperChest', (0, 1.215, -0.005)),
    ('head', 'neck', (0, 1.27, 0)),
]
for side, sg in (('left', 1), ('right', -1)):
    BONES += [
        (side + 'Shoulder', 'upperChest', (sg * 0.03, 1.185, 0)),
        (side + 'UpperArm', side + 'Shoulder', (sg * 0.115, 1.18, 0)),
        (side + 'LowerArm', side + 'UpperArm', (sg * 0.345, 1.18, 0)),
        (side + 'Hand', side + 'LowerArm', (sg * 0.555, 1.18, 0)),
        (side + 'UpperLeg', 'hips', (sg * 0.068, 0.80, 0)),
        (side + 'LowerLeg', side + 'UpperLeg', (sg * 0.068, 0.44, 0)),
        (side + 'Foot', side + 'LowerLeg', (sg * 0.068, 0.085, 0)),
        (side + 'Toes', side + 'Foot', (sg * 0.068, 0.02, 0.09)),
    ]
BI = {b[0]: i for i, b in enumerate(BONES)}
NB = len(BONES)


def W(n, **kw):
    """Dense weight matrix from bone-name -> weight (scalar or array)."""
    w = np.zeros((n, NB))
    for k, v in kw.items():
        w[:, BI[k]] = v
    return w


def side_name(sg):
    return 'left' if sg > 0 else 'right'


# ---------------------------------------------------------------- geometry
def grid_faces(nr, nc, wrap=True):
    f = []
    for i in range(nr - 1):
        for j in range(nc if wrap else nc - 1):
            a = i * nc + j
            b = i * nc + (j + 1) % nc
            c = (i + 1) * nc + j
            d = (i + 1) * nc + (j + 1) % nc
            f += [[a, c, b], [b, c, d]]
    return np.array(f)


def orient(v, f, center=None, direction=None):
    """Flip faces so normals point away from center (or along direction)."""
    tri = v[f]
    n = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    if direction is not None:
        s = (n @ np.asarray(direction, float)).sum()
    else:
        if center is None:
            center = v.mean(0)
        s = (n * (tri.mean(1) - center)).sum()
    return f[:, ::-1].copy() if s < 0 else f


def unit_sphere(nu=24, nv=14):
    th = np.linspace(0, math.pi, nv + 1)[:, None]
    ph = np.linspace(0, 2 * math.pi, nu, endpoint=False)[None, :]
    x = np.sin(th) * np.sin(ph)
    y = np.cos(th) * np.ones_like(ph)
    z = np.sin(th) * np.cos(ph)
    v = np.stack([x, y, z], -1).reshape(-1, 3)
    return v, grid_faces(nv + 1, nu)


def rot_y(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def rot_z(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def rot_x(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def ellipsoid(center, semi, nu=24, nv=14, rot=None, ymin=None):
    v, f = unit_sphere(nu, nv)
    v = v * np.asarray(semi, float)
    if rot is not None:
        v = v @ rot.T
    v = v + np.asarray(center, float)
    if ymin is not None:
        v[:, 1] = np.maximum(v[:, 1], ymin)
    return v, orient(v, f)


def loft(rings, caps=True):
    rings = np.asarray(rings, float)
    if caps:
        first = np.repeat(rings[0].mean(0)[None], rings.shape[1], 0)
        last = np.repeat(rings[-1].mean(0)[None], rings.shape[1], 0)
        rings = np.concatenate([first[None], rings, last[None]])
    nr, nc = rings.shape[:2]
    v = rings.reshape(-1, 3)
    return v, orient(v, grid_faces(nr, nc))


def ring_y(y, cx, cz, rx, rz, n=28):
    a = np.linspace(0, 2 * math.pi, n, endpoint=False)
    return np.stack([cx + rx * np.sin(a), np.full(n, y), cz + rz * np.cos(a)], -1)


def ring_x(x, cy, cz, ry, rz, n=24):
    a = np.linspace(0, 2 * math.pi, n, endpoint=False)
    return np.stack([np.full(n, x), cy + ry * np.cos(a), cz + rz * np.sin(a)], -1)


def tube(points, radius, n=10):
    """Thin tube along a polyline."""
    points = np.asarray(points, float)
    rings = []
    for i, p in enumerate(points):
        t = points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]
        t = t / np.linalg.norm(t)
        ref = np.array([1.0, 0, 0]) if abs(t[0]) < 0.9 else np.array([0, 0, 1.0])
        u = np.cross(t, ref)
        u /= np.linalg.norm(u)
        w = np.cross(t, u)
        r = radius[i] if np.ndim(radius) else radius
        a = np.linspace(0, 2 * math.pi, n, endpoint=False)[:, None]
        rings.append(p + r * (np.cos(a) * u + np.sin(a) * w))
    return loft(rings)


def normals(v, f):
    tri = v[f]
    fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    key = np.round(v / 1e-5).astype(np.int64)
    _, inv = np.unique(key, axis=0, return_inverse=True)
    inv = inv.reshape(-1)
    acc = np.zeros((inv.max() + 1, 3))
    for k in range(3):
        np.add.at(acc, inv[f[:, k]], fn)
    n = acc[inv]
    ln = np.linalg.norm(n, axis=1, keepdims=True)
    n = np.where(ln > 1e-12, n / np.maximum(ln, 1e-12), np.array([0, 0, 1.0]))
    return n


def raycast_z(v, f, pts):
    """For each (x, y), the largest z where the mesh is hit looking down -Z."""
    tri = v[f]
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
    d = (b[:, 1] - c[:, 1]) * (a[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (a[:, 1] - c[:, 1])
    ok = np.abs(d) > 1e-14
    a, b, c, d = a[ok], b[ok], c[ok], d[ok]
    out = np.full(len(pts), np.nan)
    for i, (px, py) in enumerate(pts):
        scale = 1.0
        for _ in range(60):
            qx = px * scale
            l1 = ((b[:, 1] - c[:, 1]) * (qx - c[:, 0]) + (c[:, 0] - b[:, 0]) * (py - c[:, 1])) / d
            l2 = ((c[:, 1] - a[:, 1]) * (qx - c[:, 0]) + (a[:, 0] - c[:, 0]) * (py - c[:, 1])) / d
            l3 = 1 - l1 - l2
            hit = (l1 >= -1e-9) & (l2 >= -1e-9) & (l3 >= -1e-9)
            if hit.any():
                out[i] = (l1 * a[:, 2] + l2 * b[:, 2] + l3 * c[:, 2])[hit].max()
                break
            scale *= 0.985
    return out


class Geo:
    """One primitive: accumulates parts that share a material."""

    def __init__(self):
        self.v, self.f, self.uv, self.w, self.n = [], [], [], [], 0
        self.nrm = []
        self.targets = {}

    def add(self, v, f, w, uv=None, nrm=None, targets=None):
        v = np.asarray(v, float)
        self.f.append(np.asarray(f, int) + self.n)
        self.v.append(v)
        self.uv.append(np.zeros((len(v), 2)) if uv is None else np.asarray(uv, float))
        self.w.append(w)
        self.nrm.append(normals(v, np.asarray(f, int)) if nrm is None else nrm)
        for k, d in (targets or {}).items():
            self.targets.setdefault(k, []).append((self.n, d))
        self.n += len(v)

    def arrays(self):
        v = np.concatenate(self.v)
        f = np.concatenate(self.f)
        uv = np.concatenate(self.uv)
        w = np.concatenate(self.w)
        n = np.concatenate(self.nrm)
        idx = np.argsort(-w, axis=1)[:, :4]
        ww = np.take_along_axis(w, idx, 1)
        ww = ww / ww.sum(1, keepdims=True)
        idx = np.where(ww > 0, idx, 0)
        return v, f, uv, n, idx, ww


# ---------------------------------------------------------------- textures
SS = 4  # supersampling


class Atlas:
    def __init__(self, size=1024):
        self.size = size
        self.img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
        self.x = self.y = self.rowh = 0
        self.rect = {}

    def add(self, name, im):
        pad = 6
        w, h = im.size
        if self.x + w + pad > self.size:
            self.x = 0
            self.y += self.rowh + pad
            self.rowh = 0
        self.img.paste(im, (self.x, self.y))
        s = self.size
        self.rect[name] = (self.x / s, self.y / s, (self.x + w) / s, (self.y + h) / s)
        self.x += w + pad
        self.rowh = max(self.rowh, h)


def canvas(w, h):
    im = Image.new('RGBA', (w * SS, h * SS), (0, 0, 0, 0))
    return im, ImageDraw.Draw(im)


def done(im, w, h):
    return im.resize((w, h), Image.LANCZOS)


def ell(d, W_, H_, cx, cy, rx, ry, **kw):
    d.ellipse([(cx - rx) * W_, (cy - ry) * H_, (cx + rx) * W_, (cy + ry) * H_], **kw)


def draw_eye(flip):
    """Open eye. Drawn for the character's left eye (outer corner on image right)."""
    w = h = 256
    Wp, Hp = w * SS, h * SS
    scl = Image.new('L', (Wp, Hp), 0)
    ell(ImageDraw.Draw(scl), Wp, Hp, 0.5, 0.53, 0.40, 0.33, fill=255)
    im = Image.new('RGBA', (Wp, Hp), (0, 0, 0, 0))
    im.paste((252, 252, 255, 255), mask=scl)
    # iris with vertical gradient
    iris = Image.new('RGBA', (Wp, Hp), (0, 0, 0, 0))
    grad = np.zeros((Hp, Wp, 4), np.uint8)
    t = np.clip((np.arange(Hp) / Hp - 0.22) / 0.62, 0, 1)[:, None]
    top, bot = np.array([44, 86, 158]), np.array([150, 214, 248])
    grad[..., :3] = (top * (1 - t) + bot * t)[:, None, :]
    grad[..., 3] = 255
    gim = Image.fromarray(grad)
    m = Image.new('L', (Wp, Hp), 0)
    ell(ImageDraw.Draw(m), Wp, Hp, 0.5, 0.53, 0.235, 0.31, fill=255)
    iris.paste(gim, mask=m)
    di = ImageDraw.Draw(iris)
    ell(di, Wp, Hp, 0.5, 0.53, 0.235, 0.31, outline=(30, 52, 108, 255), width=int(0.022 * Wp))
    ell(di, Wp, Hp, 0.5, 0.52, 0.095, 0.135, fill=(24, 38, 84, 255))
    ell(di, Wp, Hp, 0.5, 0.71, 0.13, 0.07, fill=(186, 236, 255, 255))
    # shadow cast by the upper lid
    sh = Image.new('RGBA', (Wp, Hp), (0, 0, 0, 0))
    ell(ImageDraw.Draw(sh), Wp, Hp, 0.5, 0.20, 0.50, 0.17, fill=(30, 40, 90, 95))
    iris = Image.alpha_composite(iris, Image.composite(sh, Image.new('RGBA', (Wp, Hp), (0, 0, 0, 0)), m))
    clip = Image.new('RGBA', (Wp, Hp), (0, 0, 0, 0))
    clip.paste(iris, mask=scl)
    im = Image.alpha_composite(im, Image.composite(sh, Image.new('RGBA', (Wp, Hp), (0, 0, 0, 0)), scl))
    im = Image.alpha_composite(im, clip)
    d = ImageDraw.Draw(im)
    lash = (26, 30, 62, 255)
    d.arc([0.075 * Wp, 0.17 * Hp, 0.925 * Wp, 0.89 * Hp], 184, 356, fill=lash, width=int(0.072 * Hp))
    d.polygon([(0.86 * Wp, 0.40 * Hp), (0.985 * Wp, 0.415 * Hp), (0.905 * Wp, 0.56 * Hp)], fill=lash)
    d.polygon([(0.07 * Wp, 0.47 * Hp), (0.13 * Wp, 0.40 * Hp), (0.125 * Wp, 0.53 * Hp)], fill=lash)
    d.arc([0.10 * Wp, 0.20 * Hp, 0.90 * Wp, 0.865 * Hp], 40, 112, fill=(70, 70, 105, 255), width=int(0.014 * Hp))
    if flip:
        im = im.transpose(Image.FLIP_LEFT_RIGHT)
        d = ImageDraw.Draw(im)
    ell(d, Wp, Hp, 0.405, 0.40, 0.062, 0.062, fill=(255, 255, 255, 255))
    ell(d, Wp, Hp, 0.60, 0.66, 0.03, 0.03, fill=(255, 255, 255, 235))
    return done(im, w, h)


def draw_closed():
    w, h = 256, 96
    im, d = canvas(w, h)
    Wp, Hp = w * SS, h * SS
    d.arc([0.06 * Wp, -1.05 * Hp, 0.94 * Wp, 0.80 * Hp], 22, 158, fill=(26, 30, 62, 255), width=int(0.17 * Hp))
    return done(im, w, h)


def draw_mouth():
    w = h = 128
    im, d = canvas(w, h)
    Wp = w * SS
    m = Image.new('L', (Wp, Wp), 0)
    ell(ImageDraw.Draw(m), Wp, Wp, 0.5, 0.5, 0.46, 0.46, fill=255)
    im.paste((126, 44, 58, 255), mask=m)
    tg = Image.new('RGBA', (Wp, Wp), (0, 0, 0, 0))
    ell(ImageDraw.Draw(tg), Wp, Wp, 0.5, 0.92, 0.33, 0.30, fill=(238, 132, 142, 255))
    cl = Image.new('RGBA', (Wp, Wp), (0, 0, 0, 0))
    cl.paste(tg, mask=m)
    im = Image.alpha_composite(im, cl)
    ell(ImageDraw.Draw(im), Wp, Wp, 0.5, 0.5, 0.46, 0.46, outline=(84, 28, 40, 255), width=int(0.06 * Wp))
    return done(im, w, h)


def draw_brow():
    w, h = 128, 32
    im, d = canvas(w, h)
    Wp, Hp = w * SS, h * SS
    d.rounded_rectangle([0.04 * Wp, 0.25 * Hp, 0.96 * Wp, 0.75 * Hp], radius=0.25 * Hp, fill=(38, 48, 96, 255))
    return done(im, w, h)


def draw_blush():
    w, h = 128, 64
    yy, xx = np.mgrid[0:h, 0:w]
    r = np.sqrt(((xx - w / 2) / (w / 2)) ** 2 + ((yy - h / 2) / (h / 2)) ** 2)
    a = (np.clip(1 - r, 0, 1) ** 1.3 * 105).astype(np.uint8)
    arr = np.zeros((h, w, 4), np.uint8)
    arr[..., :3] = (255, 140, 150)
    arr[..., 3] = a
    return Image.fromarray(arr)


def draw_nose():
    w = h = 32
    yy, xx = np.mgrid[0:h, 0:w]
    r = np.sqrt(((xx - w / 2) / (w / 2)) ** 2 + ((yy - h / 2) / (h / 2)) ** 2)
    arr = np.zeros((h, w, 4), np.uint8)
    arr[..., :3] = (214, 138, 122)
    arr[..., 3] = (np.clip(1 - r, 0, 1) ** 0.8 * 200).astype(np.uint8)
    return Image.fromarray(arr)


def draw_nor():
    """NOR gate symbol used as the hair clip."""
    w, h = 256, 160
    Wp, Hp = w * SS, h * SS

    def shape(d, fill, lw):
        ts = np.linspace(0, 1, 40)
        top = [(0.25 + 0.43 * t, 0.5 - 0.31 * (1 - t ** 2)) for t in ts]
        bot = [(0.25 + 0.43 * t, 0.5 + 0.31 * (1 - t ** 2)) for t in ts[::-1]]
        back = [(0.25 + 0.085 * math.sin(math.pi * s), 0.81 - 0.62 * s) for s in np.linspace(0, 1, 30)]
        poly = [(x * Wp, y * Hp) for x, y in top + bot + back]
        for y in (0.36, 0.64):
            d.line([(0.07 * Wp, y * Hp), (0.33 * Wp, y * Hp)], fill=fill, width=lw)
        d.line([(0.80 * Wp, 0.5 * Hp), (0.95 * Wp, 0.5 * Hp)], fill=fill, width=lw)
        return poly

    im = Image.new('RGBA', (Wp, Hp), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    dark, white = (30, 40, 84, 255), (255, 255, 255, 255)
    poly = shape(d, dark, int(0.13 * Hp))
    d.polygon(poly, fill=dark)
    d.line(poly + [poly[0]], fill=dark, width=int(0.10 * Hp), joint='curve')
    r = 0.062
    d.ellipse([(0.745 - r - 0.02) * Wp, (0.5 * Hp - (r + 0.02) * Wp), (0.745 + r + 0.02) * Wp, (0.5 * Hp + (r + 0.02) * Wp)], fill=dark)
    shape(d, white, int(0.065 * Hp))
    d.polygon(poly, fill=white)
    d.ellipse([(0.745 - r) * Wp, 0.5 * Hp - r * Wp, (0.745 + r) * Wp, 0.5 * Hp + r * Wp], fill=white)
    d.ellipse([(0.745 - r * 0.45) * Wp, 0.5 * Hp - r * 0.45 * Wp, (0.745 + r * 0.45) * Wp, 0.5 * Hp + r * 0.45 * Wp], fill=(188, 222, 250, 255))
    return done(im, w, h)


def draw_chip():
    w = h = 192
    im, d = canvas(w, h)
    Wp = w * SS
    white = (255, 255, 255, 255)
    for i in range(4):
        p = (0.32 + 0.12 * i) * Wp
        d.line([(p, 0.06 * Wp), (p, 0.94 * Wp)], fill=white, width=int(0.035 * Wp))
        d.line([(0.06 * Wp, p), (0.94 * Wp, p)], fill=white, width=int(0.035 * Wp))
    d.rounded_rectangle([0.2 * Wp, 0.2 * Wp, 0.8 * Wp, 0.8 * Wp], radius=0.05 * Wp, fill=white)
    d.rounded_rectangle([0.25 * Wp, 0.25 * Wp, 0.75 * Wp, 0.75 * Wp], radius=0.03 * Wp, fill=(118, 170, 228, 255))
    d.ellipse([0.30 * Wp, 0.30 * Wp, 0.37 * Wp, 0.37 * Wp], fill=white)
    return done(im, w, h)


def hair_texture():
    w, h = 512, 512
    base = np.array(rgb('#1d2a5a')) * 255
    dark = np.array(rgb('#141d44')) * 255
    hi = np.array(rgb('#4c6dbb')) * 255
    v = (np.arange(h) / h)[:, None]
    strand = rng.normal(0, 1, w)
    strand = np.convolve(np.tile(strand, 3), np.ones(5) / 5, 'same')[w:2 * w]
    col = base[None, None, :] * np.ones((h, w, 1))
    col = col + strand[None, :, None] * 5.0
    t = smooth(0.45, 1.0, v)[..., None]
    col = col * (1 - t * 0.55) + dark * (t * 0.55)
    # highlight ring with jagged edges
    jag = np.convolve(np.tile(rng.uniform(-1, 1, w), 3), np.ones(9) / 9, 'same')[w:2 * w]
    center = 0.215 + 0.018 * jag[None, :]
    width = 0.032 + 0.016 * np.abs(np.roll(jag, 11))[None, :]
    a = np.clip(1 - np.abs(v - center) / width, 0, 1) ** 0.7
    a = (a * 0.62)[..., None]
    col = col * (1 - a) + hi * a
    arr = np.concatenate([np.clip(col, 0, 255), np.full((h, w, 1), 255.0)], -1).astype(np.uint8)
    return Image.fromarray(arr).filter(ImageFilter.GaussianBlur(0.6))


# ---------------------------------------------------------------- build model
G = {k: Geo() for k in ('skin', 'hoodie', 'navy', 'tights', 'white', 'hair')}
FACE = Geo()   # textured decals with morph targets (eyes, mouth, brows...)

atlas = Atlas()
atlas.add('eyeL', draw_eye(False))
atlas.add('eyeR', draw_eye(True))
atlas.add('clip', draw_nor())
atlas.add('chip', draw_chip())
atlas.add('closed', draw_closed())
atlas.add('mouth', draw_mouth())
atlas.add('blush', draw_blush())
atlas.add('brow', draw_brow())
atlas.add('nose', draw_nose())

# ---- head
HC = np.array([0, 1.385, 0.0])


def head_T(p):
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    t = np.clip(-y, 0, 1)
    X = x * 0.097 * (1 - 0.34 * t ** 2.2)
    Y = np.where(y > 0, y * 0.118, y * 0.120)
    Z = z * 0.104 * (1 - 0.10 * t ** 2) + 0.010 * t ** 2
    return np.stack([X, Y, Z], -1) + HC


hv, hf = unit_sphere(56, 36)
hv = head_T(hv)
hf = orient(hv, hf)
G['skin'].add(hv, hf, W(len(hv), head=1))

# ---- neck
rings = [ring_y(y, 0, -0.004 + 0.012 * (y - 1.19) / 0.11, 0.034, 0.034, 20) for y in np.linspace(1.17, 1.31, 6)]
nv_, nf_ = loft(rings)
wh = smooth(1.235, 1.29, nv_[:, 1])
G['skin'].add(nv_, nf_, W(len(nv_), neck=1 - wh, head=wh))


# ---- hoodie torso
def torso_w(v):
    y = v[:, 1]
    centers = [('hips', 0.82), ('spine', 0.95), ('chest', 1.055), ('upperChest', 1.16)]
    w = np.zeros((len(v), NB))
    for i, (name, c) in enumerate(centers):
        lo = centers[i - 1][1] if i > 0 else None
        hi = centers[i + 1][1] if i < len(centers) - 1 else None
        a = np.ones(len(v))
        if lo is not None:
            a = np.minimum(a, np.clip((y - lo) / (c - lo), 0, 1))
        if hi is not None:
            a = np.minimum(a, np.clip((hi - y) / (hi - c), 0, 1))
        w[:, BI[name]] = a
    return w


TS = 0.92
torso_prof = [  # y, rx, rz, cz
    (0.705, 0.160, 0.124, 0.0), (0.725, 0.170, 0.131, 0.0), (0.750, 0.172, 0.133, 0.0),
    (0.765, 0.178, 0.137, 0.0), (0.82, 0.183, 0.140, 0.0), (0.90, 0.182, 0.138, 0.002),
    (1.00, 0.178, 0.134, 0.004), (1.08, 0.172, 0.128, 0.004), (1.14, 0.160, 0.119, 0.002),
    (1.185, 0.136, 0.102, 0.0), (1.212, 0.098, 0.082, -0.002), (1.228, 0.064, 0.064, -0.004),
]
rings = [ring_y(y, 0, cz, rx * TS, rz * TS, 40) for y, rx, rz, cz in torso_prof]
tv, tf = loft(rings)
G['hoodie'].add(tv, tf, torso_w(tv))
TORSO = (tv, tf)

# hood resting on the back + collar ring
v, f = ellipsoid((0, 1.185, -0.088), (0.108, 0.075, 0.055), 28, 16)
G['hoodie'].add(v, f, W(len(v), upperChest=1))
a = np.linspace(0, 2 * math.pi, 36, endpoint=False)
collar = np.stack([0.070 * np.sin(a), 1.228 - 0.016 * np.cos(a), -0.010 + 0.070 * np.cos(a)], -1)
collar_r = 0.020 + 0.008 * (1 - np.cos(a)) / 2
rings = []
for k in np.linspace(0, 2 * math.pi, 12, endpoint=False):
    out = np.stack([np.sin(a), np.zeros_like(a), np.cos(a)], -1)
    rings.append(collar + collar_r[:, None] * (np.cos(k) * out + np.sin(k) * np.array([0, 1.0, 0])))
rings = np.array(rings)
cv = rings.reshape(-1, 3)
# close the torus in the ring direction
nr_, nc_ = 12, 36
extra = []
for j in range(nc_):
    a0 = (nr_ - 1) * nc_ + j
    b0 = (nr_ - 1) * nc_ + (j + 1) % nc_
    c0 = j
    d0 = (j + 1) % nc_
    extra += [[a0, c0, b0], [b0, c0, d0]]
cf = np.concatenate([grid_faces(nr_, nc_), np.array(extra)])
# orient torus by local test: normals should point away from the ring centre line
tri = cv[cf]
fnrm = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
cl = np.repeat(collar[None], nr_, 0).reshape(-1, 3)
if (fnrm * (tri.mean(1) - cl[cf].mean(1))).sum() < 0:
    cf = cf[:, ::-1].copy()
G['hoodie'].add(cv, cf, W(len(cv), upperChest=0.7, neck=0.3))

# drawstrings
for sg in (1, -1):
    ys = np.linspace(1.212, 1.035, 12)
    xs = sg * (0.030 + 0.006 * (1.212 - ys) / 0.18)
    zs = raycast_z(tv, tf, np.stack([xs, ys], -1)) + 0.004
    pts = np.stack([xs, ys, zs], -1)
    rad = np.full(len(ys), 0.0042)
    rad[-2:] = 0.006
    v, f = tube(pts, rad, 8)
    G['navy'].add(v, f, torso_w(v))

# ---- sleeves, hands
sleeve_prof = [(0.085, 0.074), (0.16, 0.070), (0.25, 0.066), (0.34, 0.064), (0.42, 0.069),
               (0.475, 0.071), (0.505, 0.060), (0.515, 0.043), (0.530, 0.041), (0.552, 0.040), (0.556, 0.030)]
for sg in (1, -1):
    s = side_name(sg)
    rings = [ring_x(sg * x, 1.18 - 0.012 * smooth(0.2, 0.5, x), 0, r, r * 0.92, 24) for x, r in sleeve_prof]
    v, f = loft(rings)
    ax = np.abs(v[:, 0])
    wl = smooth(0.315, 0.375, ax)
    wu = smooth(0.08, 0.17, ax) * (1 - wl)
    G['hoodie'].add(v, f, W(len(v), **{s + 'LowerArm': wl, s + 'UpperArm': wu, 'upperChest': 1 - wl - wu}))
    # wrist + palm + thumb
    hy = 1.168
    rings = [ring_x(sg * x, hy, 0, 0.020, 0.024, 14) for x in (0.53, 0.58)]
    v, f = loft(rings)
    G['skin'].add(v, f, W(len(v), **{s + 'Hand': 1}))
    v, f = ellipsoid((sg * 0.625, hy, 0.0), (0.062, 0.015, 0.034), 20, 12)
    G['skin'].add(v, f, W(len(v), **{s + 'Hand': 1}))
    v, f = ellipsoid((sg * 0.606, hy - 0.003, 0.036), (0.030, 0.011, 0.013), 14, 10, rot=rot_y(-sg * 0.7))
    G['skin'].add(v, f, W(len(v), **{s + 'Hand': 1}))

# ---- pelvis, shorts, legs, shoes
v, f = ellipsoid((0, 0.80, 0), (0.115, 0.075, 0.088), 24, 12)
G['navy'].add(v, f, W(len(v), hips=1))
leg_prof = [(0.84, 0.064, 0.0), (0.72, 0.062, 0.0), (0.58, 0.054, 0.0), (0.47, 0.046, 0.002),
            (0.43, 0.045, 0.0), (0.35, 0.048, -0.008), (0.24, 0.040, -0.005), (0.13, 0.031, -0.002), (0.07, 0.030, 0.0)]
for sg in (1, -1):
    s = side_name(sg)
    lx = sg * 0.068
    rings = [ring_y(y, lx, cz, r, r, 22) for y, r, cz in leg_prof]
    v, f = loft(rings)
    y = v[:, 1]
    wf = smooth(0.12, 0.07, y)
    wlow = smooth(0.48, 0.40, y) * (1 - wf)
    wup = smooth(0.85, 0.76, y) * (1 - wlow - wf)
    G['tights'].add(v, f, W(len(v), **{s + 'Foot': wf, s + 'LowerLeg': wlow, s + 'UpperLeg': wup, 'hips': 1 - wf - wlow - wup}))
    # shorts with a rolled cuff
    sp = [(0.84, 0.070), (0.70, 0.073), (0.668, 0.075), (0.666, 0.080), (0.640, 0.080), (0.638, 0.060)]
    rings = [ring_y(y, lx, 0, r, r * 1.04, 24) for y, r in sp]
    v, f = loft(rings, caps=False)
    wup = smooth(0.85, 0.76, v[:, 1])
    G['navy'].add(v, f, W(len(v), **{s + 'UpperLeg': wup, 'hips': 1 - wup}))
    # sneakers
    fw = W(1, **{s + 'Foot': 1})
    v, f = loft([ring_y(y, lx, 0.036, 0.049 * k, 0.113 * k, 28) for y, k in ((0.0, 0.96), (0.004, 1.0), (0.024, 1.0), (0.027, 0.95))])
    G['white'].add(v, f, np.repeat(fw, len(v), 0))
    v, f = ellipsoid((lx, 0.045, 0.030), (0.044, 0.050, 0.103), 24, 14, ymin=0.02)
    G['navy'].add(v, f, np.repeat(fw, len(v), 0))
    v, f = loft([ring_y(y, lx, -0.004, r, r * 1.08, 20) for y, r in ((0.05, 0.038), (0.082, 0.039), (0.088, 0.036), (0.084, 0.032))])
    G['navy'].add(v, f, np.repeat(fw, len(v), 0))
    v, f = ellipsoid((lx, 0.036, 0.104), (0.0415, 0.034, 0.041), 20, 12, ymin=0.02)
    G['white'].add(v, f, np.repeat(fw, len(v), 0))
    v, f = ellipsoid((lx, 0.076, 0.052), (0.017, 0.012, 0.044), 14, 10, rot=rot_x(0.42))
    G['white'].add(v, f, np.repeat(fw, len(v), 0))

# ---- hair shell (bob with bangs)
HAIRC = np.array([0, 1.392, -0.006])
HAIRS = np.array([0.111, 0.124, 0.117])


BANG_EDGES = [-50, -34, -15, 6, 23, 38, 50]   # strand boundaries (degrees), swept to one side


def hair_bottom(phi):
    deg = np.degrees(phi)
    d = np.abs(deg)
    bang = np.full_like(deg, 1.43)
    for lo, hi in zip(BANG_EDGES[:-1], BANG_EDGES[1:]):
        tip = lo + (hi - lo) * 0.36
        inside = (deg >= lo) & (deg <= hi)
        sl = np.where(deg < tip, (tip - deg) / (tip - lo), (deg - tip) / (hi - tip))
        tip_y = 1.403 + 0.006 * abs(math.sin(lo * 0.9))
        bang = np.where(inside, tip_y + 0.022 * np.clip(sl, 0, 1) ** 2.2, bang)
    tri2 = np.abs((deg / 24.0) % 1.0 - 0.5) * 2
    longy = 1.243 - 0.016 * smooth(60, 150, d) + 0.014 * tri2 ** 1.5
    t = smooth(49.5, 52, d)
    return bang * (1 - t) + longy * t


NCOL, NROW = 168, 36
phis = np.linspace(-math.pi, math.pi, NCOL, endpoint=False)
yb = hair_bottom(phis)
YTOP = HAIRC[1] + HAIRS[1]
YMIN = yb.min()
hair_v = np.zeros((NROW, NCOL, 3))
hair_uv = np.zeros((NROW, NCOL, 2))
for j, (phi, b) in enumerate(zip(phis, yb)):
    y_arc_end = max(b, HAIRC[1])
    th_end = math.acos((y_arc_end - HAIRC[1]) / HAIRS[1])
    drape = max(HAIRC[1] - b, 0) / HAIRS[1]
    L = th_end + drape
    for i in range(NROW):
        l = L * i / (NROW - 1)
        if l <= th_end:
            y = HAIRC[1] + HAIRS[1] * math.cos(l)
            rad = math.sin(l)
        else:
            y = HAIRC[1] - (l - th_end) * HAIRS[1]
            u = (HAIRC[1] - y) / max(HAIRC[1] - b, 1e-6)
            rad = 1 - 0.22 * u ** 2.4
        hair_v[i, j] = (HAIRC[0] + HAIRS[0] * rad * math.sin(phi), y, HAIRC[2] + HAIRS[2] * rad * math.cos(phi))
        hair_uv[i, j] = ((j + 0.5) / NCOL, (YTOP - y) / (YTOP - YMIN))
hair_v = hair_v.reshape(-1, 3)
hair_f = orient(hair_v, grid_faces(NROW, NCOL), center=HAIRC)
G['hair'].add(hair_v, hair_f, W(len(hair_v), head=1), uv=hair_uv.reshape(-1, 2))


# ---- decals (face parts, hair clip, chest emblem)
def quad_pts(cx, cy, hw, hh, n=7, rot=0.0, curve=0.0):
    u, v = np.meshgrid(np.linspace(-1, 1, n), np.linspace(1, -1, n))
    x = u * hw
    y = v * hh + curve * u ** 2
    c, s = math.cos(rot), math.sin(rot)
    return np.stack([cx + c * x - s * y, cy + s * x + c * y], -1).reshape(-1, 2)


def quad_uv(name, n=7, flipu=False):
    u0, v0, u1, v1 = atlas.rect[name]
    e = 0.5 / atlas.size
    u, v = np.meshgrid(np.linspace(0, 1, n), np.linspace(0, 1, n))
    if flipu:
        u = 1 - u
    return np.stack([u0 + e + u * (u1 - u0 - 2 * e), v0 + e + v * (v1 - v0 - 2 * e)], -1).reshape(-1, 2)


def decal(surf, pts, uv, eps, w_fn, variants=None, n=7):
    def lift(p):
        z = raycast_z(surf[0], surf[1], p) + eps
        return np.stack([p[:, 0], p[:, 1], z], -1)

    base = lift(pts)
    f = orient(base + np.array([0, 0, 0.0]), grid_faces(n, n, wrap=False), direction=(0, 0, 1))
    # collapsed (zero-area) quads cannot be oriented by themselves: use a reference grid
    ref = np.stack(list(np.meshgrid(np.linspace(-1, 1, n), np.linspace(1, -1, n))) + [np.zeros((n, n))], -1).reshape(-1, 3)
    f = orient(ref, grid_faces(n, n, wrap=False), direction=(0, 0, 1))
    tg = {k: lift(p) - base for k, p in (variants or {}).items()}
    nrm = np.tile(np.array([0, 0, 1.0]), (len(base), 1))
    FACE.add(base, f, w_fn(base), uv=uv, nrm=nrm, targets=tg)


HEAD = (hv, hf)
head_w = lambda v: W(len(v), head=1)
EYE_X, EYE_Y, EYE_HW, EYE_HH = 0.0420, 1.358, 0.0310, 0.0300
LINE_Y = EYE_Y - 0.010


def collapse(p, y0):
    q = p.copy()
    q[:, 1] = y0
    return q


# blush and nose first (drawn below the rest)
for sg in (1, -1):
    decal(HEAD, quad_pts(sg * 0.056, 1.328, 0.019, 0.010), quad_uv('blush'), 0.0006, head_w)
decal(HEAD, quad_pts(0, 1.333, 0.0035, 0.0035, n=3), quad_uv('nose', n=3), 0.0008, head_w, n=3)

for sg in (1, -1):
    S_ = 'L' if sg > 0 else 'R'
    p = quad_pts(sg * EYE_X, EYE_Y, EYE_HW, EYE_HH)
    wide = quad_pts(sg * EYE_X, EYE_Y, EYE_HW * 1.10, EYE_HH * 1.14)
    decal(HEAD, p, quad_uv('eye' + S_), 0.0010, head_w,
          variants={'blink' + S_: collapse(p, LINE_Y), 'happy' + S_: collapse(p, LINE_Y), 'wide': wide})
    full = quad_pts(sg * EYE_X, LINE_Y, 0.0295, 0.0100)
    zero = collapse(full, LINE_Y)
    decal(HEAD, zero, quad_uv('closed', flipu=(sg < 0)), 0.0014, head_w, variants={'blink' + S_: full})
    # happy eyes: the same arc drawn upside down (UV flipped vertically)
    arch = quad_pts(sg * EYE_X, LINE_Y + 0.006, 0.0295, 0.0100)
    uv = quad_uv('closed', flipu=(sg < 0)).reshape(7, 7, 2)[::-1].reshape(-1, 2)
    decal(HEAD, collapse(arch, LINE_Y + 0.006), uv, 0.0014, head_w, variants={'happy' + S_: arch})

MOUTH_Y = 1.3025


def mouth(w, h, curve, dy=0.0):
    return quad_pts(0, MOUTH_Y + dy, w, h, n=9, curve=curve)


m0 = mouth(0.0150, 0.0011, 0.0035)
decal(HEAD, m0, quad_uv('mouth', n=9), 0.0012, head_w, n=9, variants={
    'aa': mouth(0.0150, 0.0135, 0.0005, -0.004),
    'ih': mouth(0.0185, 0.0050, 0.0015, -0.001),
    'ou': mouth(0.0070, 0.0065, 0.0, -0.001),
    'ee': mouth(0.0170, 0.0075, 0.0012, -0.002),
    'oh': mouth(0.0100, 0.0115, 0.0, -0.003),
    'smile': mouth(0.0190, 0.0085, 0.0060, -0.002),
    'frown': mouth(0.0130, 0.0011, -0.0035, -0.001),
})

for sg in (1, -1):
    bx, by = sg * 0.043, 1.3995
    p = quad_pts(bx, by, 0.019, 0.0022, n=5, rot=sg * 0.10, curve=-0.0025)
    decal(HEAD, p, quad_uv('brow', n=5), 0.0010, head_w, n=5, variants={
        'browAngry': quad_pts(bx, by - 0.006, 0.021, 0.0032, n=5, rot=sg * 0.42, curve=-0.001),
        'browSad': quad_pts(bx, by + 0.002, 0.021, 0.0030, n=5, rot=-sg * 0.30, curve=-0.002),
        'browUp': quad_pts(bx, by + 0.008, 0.021, 0.0030, n=5, rot=sg * 0.10, curve=-0.004),
    })

# NOR gate hair clip (on the character's right side) and chest emblem (left chest)
decal((hair_v, hair_f), quad_pts(-0.062, 1.450, 0.030, 0.01875, rot=0.20), quad_uv('clip'), 0.003, head_w)
decal(TORSO, quad_pts(0.062, 1.085, 0.021, 0.021), quad_uv('chip'), 0.0015, torso_w)

TARGETS = ['blinkL', 'blinkR', 'happyL', 'happyR', 'wide', 'aa', 'ih', 'ou', 'ee', 'oh',
           'smile', 'frown', 'browAngry', 'browSad', 'browUp']
EXPRESSIONS = {
    'neutral': {},
    'blink': {'blinkL': 1, 'blinkR': 1},
    'blinkLeft': {'blinkL': 1},
    'blinkRight': {'blinkR': 1},
    'aa': {'aa': 1}, 'ih': {'ih': 1}, 'ou': {'ou': 1}, 'ee': {'ee': 1}, 'oh': {'oh': 1},
    'happy': {'happyL': 1, 'happyR': 1, 'smile': 1},
    'relaxed': {'happyL': 1, 'happyR': 1},
    'angry': {'browAngry': 1, 'frown': 1},
    'sad': {'browSad': 1, 'frown': 0.7},
    'surprised': {'wide': 1, 'browUp': 1, 'oh': 0.7},
}
EXPR_OVERRIDES = {
    'happy': {'overrideBlink': 'block', 'overrideMouth': 'blend'},
    'relaxed': {'overrideBlink': 'block'},
    'surprised': {'overrideMouth': 'blend'},
}

# ---------------------------------------------------------------- glTF / VRM
MATS = {
    'skin': dict(base=rgb('#ffe6d6'), shade=rgb('#f4bfb0'), outline=rgb('#8a5a50')),
    'hoodie': dict(base=rgb('#a9d2f3'), shade=rgb('#7fa9dc'), outline=rgb('#35508a')),
    'navy': dict(base=rgb('#222f63'), shade=rgb('#151d44'), outline=rgb('#0c1230')),
    'tights': dict(base=rgb('#26262c'), shade=rgb('#121216'), outline=rgb('#000000')),
    'white': dict(base=rgb('#f7f8fb'), shade=rgb('#cfd6e6'), outline=rgb('#4a5578')),
    'hair': dict(base=[1, 1, 1], shade=rgb('#9aa4d8'), outline=rgb('#0c1230'), tex='hair', double=True),
}

buf = bytearray()
views, accessors = [], []


def add_view(data, target=None):
    while len(buf) % 4:
        buf.append(0)
    v = {'buffer': 0, 'byteOffset': len(buf), 'byteLength': len(data)}
    if target:
        v['target'] = target
    buf.extend(data)
    views.append(v)
    return len(views) - 1


def add_acc(arr, ctype, atype, target=None, minmax=False):
    arr = np.ascontiguousarray(arr)
    a = {'bufferView': add_view(arr.tobytes(), target), 'componentType': ctype, 'count': len(arr), 'type': atype}
    if minmax:
        a['min'] = arr.min(0).tolist()
        a['max'] = arr.max(0).tolist()
    accessors.append(a)
    return len(accessors) - 1


def png_bytes(im):
    b = io.BytesIO()
    im.save(b, 'PNG', optimize=True)
    return b.getvalue()


images, textures = [], []
tex_index = {}
for name, im in (('hair', hair_texture()), ('atlas', atlas.img)):
    images.append({'name': name, 'bufferView': add_view(png_bytes(im)), 'mimeType': 'image/png'})
    textures.append({'sampler': 0, 'source': len(images) - 1})
    tex_index[name] = len(textures) - 1


def mtoon(shade, outline, width=0.0011, tex=None):
    e = {
        'specVersion': '1.0', 'transparentWithZWrite': False, 'renderQueueOffsetNumber': 0,
        'shadeColorFactor': srgb2lin(shade).tolist(), 'shadingShiftFactor': -0.05, 'shadingToonyFactor': 0.9,
        'giEqualizationFactor': 0.9,
        'outlineWidthMode': 'worldCoordinates' if width > 0 else 'none', 'outlineWidthFactor': width,
        'outlineColorFactor': srgb2lin(outline).tolist(), 'outlineLightingMixFactor': 0.0,
    }
    if tex is not None:
        e['shadeMultiplyTexture'] = {'index': tex}
    return e


materials, mat_index = [], {}
for name, m in MATS.items():
    pbr = {'baseColorFactor': srgb2lin(m['base']).tolist() + [1.0], 'metallicFactor': 0.0, 'roughnessFactor': 1.0}
    t = tex_index.get(m.get('tex'))
    if t is not None:
        pbr['baseColorTexture'] = {'index': t}
    materials.append({'name': name, 'pbrMetallicRoughness': pbr, 'doubleSided': bool(m.get('double')),
                      'extensions': {'VRMC_materials_mtoon': mtoon(m['shade'], m['outline'], tex=t)}})
    mat_index[name] = len(materials) - 1
materials.append({
    'name': 'decal', 'alphaMode': 'BLEND', 'doubleSided': True,
    'pbrMetallicRoughness': {'baseColorFactor': [1, 1, 1, 1], 'baseColorTexture': {'index': tex_index['atlas']},
                             'metallicFactor': 0.0, 'roughnessFactor': 1.0},
    'extensions': {'VRMC_materials_mtoon': mtoon([1, 1, 1], [0, 0, 0], width=0.0)},
})
mat_index['decal'] = len(materials) - 1

F32, U16, U32 = 5126, 5123, 5125


def primitive(geo, material, target_names=None):
    v, f, uv, n, j, w = geo.arrays()
    prim = {
        'attributes': {
            'POSITION': add_acc(v.astype(np.float32), F32, 'VEC3', 34962, True),
            'NORMAL': add_acc(n.astype(np.float32), F32, 'VEC3', 34962),
            'TEXCOORD_0': add_acc(uv.astype(np.float32), F32, 'VEC2', 34962),
            'JOINTS_0': add_acc(j.astype(np.uint16), U16, 'VEC4', 34962),
            'WEIGHTS_0': add_acc(w.astype(np.float32), F32, 'VEC4', 34962),
        },
        'indices': add_acc(f.astype(np.uint32).reshape(-1), U32, 'SCALAR', 34963),
        'material': mat_index[material], 'mode': 4,
    }
    if target_names:
        prim['targets'] = []
        for t in target_names:
            d = np.zeros_like(v)
            for off, delta in geo.targets.get(t, []):
                d[off:off + len(delta)] = delta
            prim['targets'].append({'POSITION': add_acc(d.astype(np.float32), F32, 'VEC3', 34962, True)})
    return prim


body_prims = [primitive(G[k], k) for k in MATS]
face_prim = primitive(FACE, 'decal', TARGETS)
meshes = [
    {'name': 'Body', 'primitives': body_prims},
    {'name': 'Face', 'primitives': [face_prim], 'weights': [0.0] * len(TARGETS), 'extras': {'targetNames': TARGETS}},
]

nodes = []
pos = {b[0]: np.array(b[2], float) for b in BONES}
for name, parent, p in BONES:
    local = pos[name] - (pos[parent] if parent else 0)
    nodes.append({'name': name, 'translation': [float(x) for x in local]})
for name, parent, _ in BONES:
    if parent:
        nodes[BI[parent]].setdefault('children', []).append(BI[name])
ibm = np.tile(np.eye(4, dtype=np.float32), (NB, 1, 1))
for name, _, p in BONES:
    ibm[BI[name], 3, :3] = -np.array(p)   # column-major: translation lives in the last column
skins = [{'joints': list(range(NB)), 'skeleton': BI['hips'],
          'inverseBindMatrices': add_acc(ibm.reshape(NB, 16), F32, 'MAT4')}]
nodes.append({'name': 'Body', 'mesh': 0, 'skin': 0})
nodes.append({'name': 'Face', 'mesh': 1, 'skin': 0})
FACE_NODE = len(nodes) - 1
nodes.append({'name': 'Noa', 'children': [BI['hips'], FACE_NODE - 1, FACE_NODE]})
ROOT = len(nodes) - 1

preset = {}
for name, binds in EXPRESSIONS.items():
    e = {'isBinary': False, 'overrideBlink': 'none', 'overrideLookAt': 'none', 'overrideMouth': 'none',
         'morphTargetBinds': [{'node': FACE_NODE, 'index': TARGETS.index(k), 'weight': float(w)} for k, w in binds.items()]}
    e.update(EXPR_OVERRIDES.get(name, {}))
    preset[name] = e

vrm = {
    'specVersion': '1.0',
    'meta': {
        'name': 'Noa', 'version': '0.1', 'authors': ['low_layer_girls'],
        'licenseUrl': 'https://vrm.dev/licenses/1.0/',
        'avatarPermission': 'onlyAuthor', 'allowExcessivelyViolentUsage': False,
        'allowExcessivelySexualUsage': False, 'commercialUsage': 'personalNonProfit',
        'allowPoliticalOrReligiousUsage': False, 'allowAntisocialOrHateUsage': False,
        'creditNotation': 'required', 'allowRedistribution': False, 'modification': 'prohibited',
    },
    'humanoid': {'humanBones': {b[0]: {'node': BI[b[0]]} for b in BONES}},
    'expressions': {'preset': preset},
    'lookAt': {'offsetFromHeadBone': [0, float(EYE_Y - pos['head'][1]), 0.09], 'type': 'expression',
               'rangeMapHorizontalInner': {'inputMaxValue': 90, 'outputScale': 0},
               'rangeMapHorizontalOuter': {'inputMaxValue': 90, 'outputScale': 0},
               'rangeMapVerticalDown': {'inputMaxValue': 90, 'outputScale': 0},
               'rangeMapVerticalUp': {'inputMaxValue': 90, 'outputScale': 0}},
    'firstPerson': {'meshAnnotations': [{'node': FACE_NODE - 1, 'type': 'auto'}, {'node': FACE_NODE, 'type': 'auto'}]},
}

gltf = {
    'asset': {'version': '2.0', 'generator': 'make_noa_vrm.py'},
    'extensionsUsed': ['VRMC_vrm', 'VRMC_materials_mtoon'],
    'extensions': {'VRMC_vrm': vrm},
    'scene': 0, 'scenes': [{'nodes': [ROOT]}],
    'nodes': nodes, 'meshes': meshes, 'skins': skins, 'materials': materials,
    'textures': textures, 'images': images,
    'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 33071}],
    'accessors': accessors, 'bufferViews': views,
}
while len(buf) % 4:
    buf.append(0)
gltf['buffers'] = [{'byteLength': len(buf)}]
js = json.dumps(gltf, separators=(',', ':')).encode()
js += b' ' * (-len(js) % 4)
out = sys.argv[1] if len(sys.argv) > 1 else 'noa.vrm'
with open(out, 'wb') as fh:
    fh.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(buf)))
    fh.write(struct.pack('<II', len(js), 0x4E4F534A))
    fh.write(js)
    fh.write(struct.pack('<II', len(buf), 0x004E4942))
    fh.write(buf)
atlas.img.save(out + '.atlas.png')
tris = sum(len(np.concatenate(g.f)) for g in list(G.values()) + [FACE])
print('wrote', out, len(js) + len(buf), 'bytes,', tris, 'triangles')
