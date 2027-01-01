"""Regenerate the three synthetic fixtures using only Python's standard library."""
from math import exp, sin, pi
from pathlib import Path
from random import Random
from struct import pack
import wave

RATE = 32000
rng = Random(416)


def save(name, duration, signal):
    frames = []
    for i in range(round(duration * RATE)):
        t = i / RATE
        fade = min(1, t * 600, (duration - t) * 100)
        frames.append(round(30000 * fade * signal(t)))
    with wave.open(str(Path(__file__).with_name(name + ".wav")), "wb") as out:
        out.setparams((1, 2, RATE, 0, "NONE", ""))
        out.writeframes(pack(f"<{len(frames)}h", *frames))


def coin(t):
    x = t if t < .08 else t - .08
    phase = 2 * pi * (990 if t < .08 else 1485) * x
    return (.75 * sin(phase) + .24 * sin(2 * phase)) * exp(-10 * x)


def laser(t):
    return sin(2 * pi * (120 * t + 160 * (1 - exp(-13 * t)))) * exp(-6 * t)


def blast(t):
    return (.55 * rng.uniform(-1, 1) + .45 * sin(2 * pi * (94 * t - 32 * t*t))) * exp(-5 * t)


save("coin", .55, coin)
save("laser", .42, laser)
save("blast", 1, blast)
