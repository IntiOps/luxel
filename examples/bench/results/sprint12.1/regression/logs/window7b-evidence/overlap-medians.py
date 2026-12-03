#!/usr/bin/env python3
"""Window 7b: per target, the nearest-rank p50 (as the bench computes it) of cold FVP and cold
interactive over all 20 runs and without the run measured while the video pipeline ran.
Uses pipeline-overlap.py's dating of the series log. Descriptive; no verdict is taken from it."""
import json, math, re, sys
from datetime import datetime
series, sampler, results = sys.argv[1:4]
T0=datetime.fromisoformat('2026-12-02T16:15:08'); P0=datetime.fromisoformat('2026-12-02T16:43:04'); P1=datetime.fromisoformat('2026-12-02T16:55:25')
points=[(T0,1)]
for line in open(sampler):
    m=re.match(r'(\S+) lines=(\d+) ', line)
    if m: points.append((datetime.fromisoformat(m[1]).replace(tzinfo=None), int(m[2])))
def when(n):
    for (ta,na),(tb,nb) in zip(points,points[1:]):
        if na<=n<=nb: return ta+(tb-ta)*((n-na)/max(1,nb-na))
    return points[-1][0]
inside={}
for n,line in enumerate(open(series),1):
    m=re.match(r'\s+run (\d+)/\d+ (.+?): cold FVP (\d+) ms', line)
    if m and P0<=when(n)<P1: inside.setdefault(m[2],[]).append(int(m[1]))
def p50(xs):
    s=sorted(xs); return s[math.ceil(len(s)*0.5)-1]
raw=json.load(open(results))['raw']['loads']
out=[]; 
for target, runs in raw.items():
    idx=inside.get(target,[])
    for metric in ('fvp','interactive'):
        allv=[r['cold'][metric] for r in runs if r.get('cold') and r['cold'].get(metric) is not None]
        rest=[r['cold'][metric] for i,r in enumerate(runs,1) if i not in idx and r.get('cold') and r['cold'].get(metric) is not None]
        if not allv or not rest: continue
        a,b=p50(allv),p50(rest)
        out.append((target,metric,len(allv),len(rest),a,b,(a-b)/b*100))
moved=[o for o in out if o[3]<o[2] and abs(o[6])>0]
print('targets in raw.loads:',len(raw),'; with a run inside the interval:',len(inside))
print('medians (fvp or interactive) that change when the overlapped run is left out:',len(moved),'of',len([o for o in out if o[3]<o[2]]))
for o in sorted(moved,key=lambda o:-abs(o[6]))[:15]: print('  %s %s: %.1f -> %.1f ms (%+.2f %%)'%(o[0],o[1],o[4],o[5],o[6]))
print('largest change: %.2f %%'%max([abs(o[6]) for o in moved] or [0]))
json.dump({'inside':inside,'rows':out},open(sys.argv[4],'w'))
