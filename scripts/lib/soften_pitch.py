"""Narrow the pitch swings of one narration WAV, in place.

  python soften_pitch.py <file.wav> <range> <shift_semitones>

range 0.75 keeps three quarters of each move away from the line's own median
pitch; shift moves the whole line. Timing and words are untouched. Praat's
overlap-add resynthesis (package praat-parselmouth), chosen by ear by Andrew
2026-12-29: asking the voice to sound calmer did not measurably change it.
"""
import math
import statistics
import sys

import parselmouth
from parselmouth.praat import call

path, keep, shift = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
sound = parselmouth.Sound(path)
manipulation = call(sound, "To Manipulation", 0.01, 70, 330)
tier = call(manipulation, "Extract pitch tier")
count = int(call(tier, "Get number of points"))
if count < 5:
    sys.exit(f"no speech pitch found in {path}")
points = [
    (call(tier, "Get time from index", i), 12 * math.log2(call(tier, "Get value at index", i) / 100))
    for i in range(1, count + 1)
]
middle = statistics.median(st for _, st in points)
call(tier, "Remove points between", 0, sound.duration)
for time, st in points:
    call(tier, "Add point", time, 100 * 2 ** ((middle + (st - middle) * keep + shift) / 12))
call([tier, manipulation], "Replace pitch tier")
call(manipulation, "Get resynthesis (overlap-add)").save(path, "WAV")
