"""Regenerate the checked-in GIFs with ImageMagick 7 and rsvg-convert. No runtime tooling."""

from base64 import b64encode
from math import cos, pi, sin, tau
from pathlib import Path
from subprocess import check_output, run
from tempfile import TemporaryDirectory

AVATARS = Path(__file__).resolve().parents[1] / 'public' / 'avatars'


def pose(sprite, center, size, angle=0):
    x, y = center
    return (f'<g transform="translate({x} {y}) rotate({angle})">'
            f'<image x="{-size/2}" y="{-size/2}" width="{size}" height="{size}" '
            f'xlink:href="data:image/png;base64,{sprite}"/></g>')


def circle(x, y, r, color):
    return f'<circle cx="{x}" cy="{y}" r="{r}" fill="{color}"/>'


def stroke(d, color, width):
    return f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{width}" stroke-linecap="round"/>'


def juggle(sprite, t):
    art = pose(sprite, (30 + .8*sin(tau*t), 26), 28, 5*sin(tau*t))
    for i, color in enumerate(('#f19c45', '#25abb4', '#e8bf48')):
        u = (t + i/3) % 1
        v = (u*2) % 1
        art += circle(30 + (1 if u < .5 else -1)*(2*v-1)*15, 25-84*v*(1-v), 2.2, color)
    return art


def drum(sprite, t):
    beat = sin(tau*t)
    art = pose(sprite, (30, 18+.7*cos(2*tau*t)), 27, beat*6)
    art += '<rect x="22" y="27" width="16" height="10" rx="3" fill="#db9138"/>'
    art += stroke('M24 30l3 5 3-5 3 5 3-5', '#884523', 1.4)
    art += '<ellipse cx="30" cy="28" rx="8" ry="2.3" fill="#ffda87"/>'
    for side in (-1, 1):
        y = 24 + 3.8*side*beat
        art += stroke(f'M{30+side*13} 22L{30+side*4} {y}', '#b2784f', 1.6)
        art += circle(30+side*4, y, 1.5, '#d3a367')
    return art


def glide(sprite, t):
    art = pose(sprite, (32+3*cos(tau*t), 20+3*sin(tau*t)), 30, 12*cos(tau*t))
    for i in range(3):
        u = (t+i/3) % 1
        x = 20-12*u
        art += stroke(f'M{x} {14+i*6}h{5*sin(pi*u)}', '#ac97cc', 1.4*sin(pi*u))
    return art


def inspect(sprite, t):
    w = tau*t
    x, y = 40+3*cos(w), 22+4*sin(w)
    glass = f'<circle cx="{x}" cy="{y}" r="5" fill="#d5f6ef" fill-opacity=".7" stroke="#75543a" stroke-width="2"/>'
    return (pose(sprite, (26, 21), 31, 7*sin(w)) + glass +
            stroke(f'M{x+3.6} {y+3.6}l4 4', '#75543a', 2.5))


def garden(sprite, t):
    water = (1-cos(tau*t))/2
    art = pose(sprite, (21, 22), 28, 8*water-3)
    art += '<path d="M29 22h7v3l5-3 1 1-6 7h-7z" fill="#6aa6a9"/>'
    art += stroke('M47 36v-5m0 3q-4 0 -4 -3q3 0 4 3m0 -1q1 -4 4 -4q0 3 -4 4', '#72a84e', 1.5)
    for i in range(2):
        u = (t+i/2) % 1
        art += circle(42+4*u, 24+5*u*u, 1.2*sin(pi*u), '#58b5d3')
    return art


def hop(sprite, t):
    v = (2*t) % 1
    h = 4*v*(1-v)
    x = 30-6*cos(tau*t)
    squash = (1-h)**4
    shadow = f'<ellipse cx="{x}" cy="36.4" rx="{7-2*h}" ry="1.1" fill="#8ea981"/>'
    body = pose(sprite, (0, 0), 28, (-9 if t < .5 else 9)*sin(pi*v))
    transform = f'translate({x} {23.5-6*h+1.6*squash}) scale({1+.1*squash} {1-.12*squash})'
    return shadow + f'<g transform="{transform}">{body}</g>'


def read_book(sprite, t):
    page = cos(tau*t)
    art = pose(sprite, (30+sin(tau*t), 16), 29, 4*sin(tau*t))
    art += '<path d="M17 25q7-1 13 3 6-4 13-3v10q-8-1-13 3-6-4-13-3z" fill="#426881"/>'
    art += '<path d="M18 24q6-1 12 3 6-4 12-3v9q-7 0-12 3-5-3-12-3z" fill="#f2d89e"/>'
    return art + f'<path d="M30 27q{7*page} -5 {11*page} -4v9q{-7*page} 0 {-11*page} 4z" fill="#fff0c9"/>'


def spin_yarn(sprite, t):
    w = tau*t
    x = 39+5*sin(w)
    art = pose(sprite, (23, 21), 31, 6*sin(w))
    art += stroke(f'M23 31q4 8 9 4t{x-32} -3', '#cb967a', 1.4)
    art += circle(x, 30, 6, '#d58a70')
    thread = stroke('M-4 -3q4 0 7 6M-5 0q3 0 5 4M0 -5q3 1 5 4', '#f7cda0', 1.1)
    return art + f'<g transform="translate({x} 30) rotate({60*sin(w)})">{thread}</g>'


def cast(sprite, t):
    art = pose(sprite, (28, 22+1.2*cos(tau*t)), 33, 4*sin(tau*t))
    for i in range(3):
        u = (t+i/3) % 1
        transform = f'translate({39+11*u} {22-16*u+1.5*sin(tau*u)}) rotate({35*u}) scale({sin(pi*u)**1.4*3.2})'
        art += f'<path transform="{transform}" d="M0 -1.35Q.15 -.2 1 0Q.18 .15 0 1.35Q-.15 .2 -1 0Q-.18 -.15 0 -1.35Z" fill="#e9b837"/>'
    return art


def skate(sprite, t):
    x, angle = 30+6*sin(tau*t), 6*cos(tau*t)
    board = stroke('M-14 -2q1 2 4 2h20q2 0 4-2', '#558e89', 2.6)
    board += circle(-8, 3, 1.8, '#b98753') + circle(8, 3, 1.8, '#b98753')
    return pose(sprite, (x, 19), 28, angle) + f'<g transform="translate({x} 32) rotate({angle})">{board}</g>'


def render(slot, draw):
    png = check_output(['magick', AVATARS / f'{slot}.webp', '-trim', '+repage', 'png:-'])
    sprite = b64encode(png).decode()
    with TemporaryDirectory() as tmp:
        frames = []
        for i in range(40):
            frame = Path(tmp) / f'{i}.png'
            svg = (f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
                   f'width="120" height="80" viewBox="0 0 60 40">{draw(sprite, i/40)}</svg>')
            run(['rsvg-convert', '-o', frame], input=svg.encode(), check=True)
            frames.append(frame)
        # Play once (two seconds) so the decorative motion needs no stop control.
        run(['magick', '-dispose', 'background', '-delay', '5', *frames, '-dither', 'None',
             '-colors', '192', '-layers', 'Optimize', '-loop', '1', AVATARS / 'working' / f'{slot}.gif'], check=True)


if __name__ == '__main__':
    (AVATARS / 'working').mkdir(exist_ok=True)
    for slot, draw in enumerate((juggle, drum, glide, inspect, garden, hop, read_book, spin_yarn, cast, skate), 1):
        render(slot, draw)
