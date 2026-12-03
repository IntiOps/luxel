#!/usr/bin/env python3
"""Window 7b: which runs of the 4G series overlapped the video pipeline, and did it show?

Inputs: the series log (one line per run and target, no timestamps) and the sampler log this
session wrote every minute (time, lines of the series log so far, pipeline process counts).
A series-log line is dated by interpolating between sampler entries; lines before the sampler
started are dated from the series start (16:15:08) at a constant pace up to the first entry.
Output: per target, the cold FVP of each run grouped by "pipeline running" / "not running",
their medians and the relative difference. Descriptive only: no verdict is taken from it.
Usage: pipeline-overlap.py <phase0-4g.log> <sampler.log> <series start ISO> <pipeline start ISO> <pipeline end ISO>
"""
import re, sys, statistics
from datetime import datetime

series, sampler, t0, p0, p1 = sys.argv[1:6]
T0 = datetime.fromisoformat(t0); P0 = datetime.fromisoformat(p0); P1 = datetime.fromisoformat(p1)
points = [(T0, 1, None)]
for line in open(sampler):
    m = re.match(r'(\S+) lines=(\d+) .* tts=(\d+) pipeline=(\d+)', line)
    if m: points.append((datetime.fromisoformat(m[1]).replace(tzinfo=None), int(m[2]), int(m[4]) > 0 or int(m[3]) > 0))
def when(n):
    for (ta, na, _), (tb, nb, _) in zip(points, points[1:]):
        if na <= n <= nb:
            return ta + (tb - ta) * ((n - na) / max(1, nb - na))
    return points[-1][0]
# The pipeline's start and end come from its own log (the sampler's process counts matched the sampler itself: not used).
end = P1
running = lambda t: t >= P0 and (end is None or t < end)
rows = {}
for n, line in enumerate(open(series), 1):
    m = re.match(r'\s+run (\d+)/\d+ (.+?): cold FVP (\d+) ms', line)
    if m: rows.setdefault(m[2], []).append((int(m[1]), int(m[3]), running(when(n))))
print(f'pipeline start {P0}, end {end}; sampler entries {len(points) - 1}')
print('target | n with | n without | median with | median without | difference %')
flagged = 0
for target, runs in rows.items():
    w = [v for _, v, on in runs if on]; o = [v for _, v, on in runs if not on]
    if not w or not o:
        print(f'{target} | {len(w)} | {len(o)} | - | - | -'); continue
    mw, mo = statistics.median(w), statistics.median(o)
    d = (mw - mo) / mo * 100
    flagged += abs(d) > 3
    print(f'{target} | {len(w)} | {len(o)} | {mw:g} | {mo:g} | {d:+.1f}')
print(f'targets whose two medians differ by more than 3 %: {flagged} of {len(rows)}')
