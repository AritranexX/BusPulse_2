"""Generate PWA + Android launcher icons (teal tile, white bus, amber pulse line)."""
from PIL import Image, ImageDraw
import os

TEAL = (15, 118, 110, 255); AMBER = (245, 158, 11, 255); WHITE = (255, 255, 255, 255); DARK = (11, 29, 26, 255)

def draw_glyph(d, S, pad):
    u = (S - 2 * pad) / 100.0
    X = lambda x: pad + x * u
    # body
    d.rounded_rectangle([X(14), X(22), X(86), X(70)], radius=10 * u, fill=WHITE)
    # windshield band
    d.rounded_rectangle([X(20), X(29), X(80), X(48)], radius=5 * u, fill=TEAL)
    for i in range(3):
        d.line([X(40 + i * 20), X(29), X(40 + i * 20), X(48)], fill=WHITE, width=max(2, int(2.4 * u)))
    # headlights
    d.ellipse([X(21), X(55), X(31), X(65)], fill=AMBER); d.ellipse([X(69), X(55), X(79), X(65)], fill=AMBER)
    # wheels
    d.ellipse([X(24), X(64), X(40), X(80)], fill=DARK); d.ellipse([X(60), X(64), X(76), X(80)], fill=DARK)
    # pulse line
    pts = [(10, 88), (34, 88), (42, 78), (50, 94), (58, 84), (64, 88), (90, 88)]
    d.line([(X(x), X(y)) for x, y in pts], fill=AMBER, width=max(3, int(3.6 * u)), joint='curve')

def tile(S, maskable=False, bg=True):
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if bg:
        if maskable: d.rectangle([0, 0, S, S], fill=TEAL)
        else: d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=TEAL)
    pad = S * (0.2 if maskable else 0.12)
    draw_glyph(d, S, pad)
    return im

os.makedirs('public/icons', exist_ok=True); os.makedirs('assets', exist_ok=True)
tile(192).save('public/icons/icon-192.png'); tile(512).save('public/icons/icon-512.png')
tile(512, maskable=True).save('public/icons/icon-maskable-512.png')
tile(1024, maskable=True).save('assets/icon-only.png')
tile(1024, maskable=True, bg=False).save('assets/icon-foreground.png')
Image.new('RGBA', (1024, 1024), TEAL).save('assets/icon-background.png')
open('public/favicon.svg', 'w').write('''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#0f766e"/><rect x="14" y="22" width="72" height="48" rx="10" fill="#fff"/><rect x="20" y="29" width="60" height="19" rx="5" fill="#0f766e"/><circle cx="26" cy="60" r="5" fill="#f59e0b"/><circle cx="74" cy="60" r="5" fill="#f59e0b"/><circle cx="32" cy="72" r="8" fill="#0b1d1a"/><circle cx="68" cy="72" r="8" fill="#0b1d1a"/><path d="M10 88H34L42 78L50 94L58 84L64 88H90" fill="none" stroke="#f59e0b" stroke-width="3.6" stroke-linejoin="round"/></svg>''')
print('icons ok')
