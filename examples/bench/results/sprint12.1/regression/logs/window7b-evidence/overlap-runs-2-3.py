#!/usr/bin/env python3
"""Window 7b: per target, runs 2 and 3 of 20 (the two runs the video pipeline overlapped,
16:43:04-16:55:25 server time) against the other 18, for cold FVP and cold interactive.
The median is the bench's nearest-rank p50. Descriptive: no verdict is taken from it.
The series log has no timestamps and the sampler started at 16:55:59, so a run is placed by its
order in the series (each run measures the 86 targets in the same order), not by a clock.
Usage: overlap-runs-2-3.py <phase0-4g.json> <out.md>"""
import json, math, sys

results, out = sys.argv[1:3]
OVERLAPPED = (2, 3)


def p50(xs):
    s = sorted(xs)
    return s[math.ceil(len(s) * 0.5) - 1]


raw = json.load(open(results))['raw']['loads']
order = {t: i for i, t in enumerate(raw, 1)}
rows = []
for target, runs in raw.items():
    for metric in ('fvp', 'interactive'):
        values = {i: r['cold'][metric] for i, r in enumerate(runs, 1) if r.get('cold') and r['cold'].get(metric) is not None}
        if len(values) != 20:
            rows.append((target, metric, None))
            continue
        rest = [v for i, v in values.items() if i not in OVERLAPPED]
        base = p50(rest)
        rows.append((target, metric, {
            'run2': values[2], 'run3': values[3], 'rest': base, 'all': p50(list(values.values())),
            'd2': (values[2] - base) / base * 100, 'd3': (values[3] - base) / base * 100,
            'min': min(rest), 'max': max(rest), 'order': order[target],
        }))

lines = [
    '# Window 7b: runs 2 and 3 of 20 against the other 18, per target',
    '',
    'Written by `overlap-runs-2-3.py` from `phase0-4g.json` (raw values). The video pipeline ran',
    '16:43:04-16:55:25 server time, during runs 2 and 3 of 20. Median: the bench\'s nearest-rank p50.',
    '"Order": the target\'s place in a run (every run measures the 86 targets in this order). The series',
    'log has no timestamps, so which measurements fell inside the interval is read from the values, not',
    'from a clock. Descriptive only: no verdict is taken from it.',
    '',
]
for metric, title in (('fvp', 'Cold FVP'), ('interactive', 'Cold interactive')):
    lines += [f'## {title} (ms)', '',
              '| Order | Target | Run 2 | Run 3 | p50 of the other 18 | Range of the other 18 | Run 2 vs p50 | Run 3 vs p50 | p50 of all 20 |',
              '|---|---|---|---|---|---|---|---|---|']
    for target, m, r in rows:
        if m != metric:
            continue
        if r is None:
            lines.append(f'| {order[target]} | {target} | - | - | - | - | - | - | fewer than 20 values |')
            continue
        lines.append(f"| {r['order']} | {target} | {r['run2']:.1f} | {r['run3']:.1f} | {r['rest']:.1f} | {r['min']:.1f}-{r['max']:.1f} | {r['d2']:+.1f} % | {r['d3']:+.1f} % | {r['all']:.1f} |")
    lines.append('')

ok = [(t, m, r) for t, m, r in rows if r]
summary = ['## Counts', '']
for metric in ('fvp', 'interactive'):
    sel = [r for t, m, r in ok if m == metric]
    for run, key in ((2, 'd2'), (3, 'd3')):
        over = sum(1 for r in sel if r[key] > 3)
        under = sum(1 for r in sel if r[key] < -3)
        outside = sum(1 for r in sel if not (r['min'] <= r['run%d' % run] <= r['max']))
        summary.append(f"- cold {metric}, run {run}: {over} of {len(sel)} targets more than 3 % above the p50 of the other 18, {under} more than 3 % below, {outside} outside the range of the other 18 (largest {max(r[key] for r in sel):+.1f} %, smallest {min(r[key] for r in sel):+.1f} %).")
    for run, key, parts in ((2, 'd2', ((1, 10), (11, 86))), (3, 'd3', ((1, 3), (4, 86)))):
        for lo, hi in parts:
            vals = sorted(r[key] for r in sel if lo <= r['order'] <= hi)
            summary.append(f"- cold {metric}, run {run}, targets {lo} to {hi} in the run's order ({len(vals)}): against the p50 of the other 18: median {p50(vals):+.1f} %, from {vals[0]:+.1f} % to {vals[-1]:+.1f} %, {sum(1 for v in vals if v > 3)} more than 3 % above.")
    changed = [(t, r) for t, m, r in ok if m == metric and r['all'] != r['rest']]
    summary.append(f"- cold {metric}: the p50 of all 20 differs from the p50 of the other 18 in {len(changed)} of {len(sel)} targets" + ('; the five largest: ' + '; '.join(f"{t} {r['all']:.1f} vs {r['rest']:.1f} ms ({(r['all'] - r['rest']) / r['rest'] * 100:+.2f} %)" for t, r in sorted(changed, key=lambda c: -abs(c[1]['all'] - c[1]['rest']) / c[1]['rest'])[:5]) if changed else '') + '.')
summary.append('')

by = {(t, m): r for t, m, r in ok}
boot = ['## H-BOOT-ARCH targets (cold FVP)', '', '| Order | Target | Run 2 | Run 3 | Range of the other 18 | p50 of all 20 | p50 without runs 2 and 3 |', '|---|---|---|---|---|---|---|']
names = ['03-luxel-dom', '05-htmx-css', '02-react-astro-css', '04-vanilla-css']
for t in names:
    r = by[(t, 'fvp')]
    boot.append(f"| {r['order']} | {t} | {r['run2']:.1f} | {r['run3']:.1f} | {r['min']:.1f}-{r['max']:.1f} | {r['all']:.1f} | {r['rest']:.1f} |")
lux = by[('03-luxel-dom', 'fvp')]
best_all = min(by[(t, 'fvp')]['all'] for t in names[1:])
best_rest = min(by[(t, 'fvp')]['rest'] for t in names[1:])
boot += ['', f"Luxel DOM against the fastest control: x{lux['all'] / best_all:.3f} over all 20 runs (the verdict's figure); x{lux['rest'] / best_rest:.3f} without runs 2 and 3 (descriptive; the verdict is taken on all 20, as the criterion says).", '']

open(out, 'w').write('\n'.join(lines[:8] + summary + boot + lines[8:]) + '\n')
print('\n'.join(summary + boot))
