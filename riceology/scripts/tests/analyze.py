#!/usr/bin/env python3 -I
"""Turns a validation run into the tables used in SAVE_TESTING.md:  python3 analyze.py results/<run>.jsonl [more.jsonl ...]
Later files override earlier ones per game (so re-runs of a few games can be layered on top)."""
import json, sys, collections, re
rows = {}
for f in sys.argv[1:]:
    for l in open(f):
        try: r = json.loads(l)
        except Exception: continue
        if 'slug' in r: rows[r['slug']] = r
AD = re.compile(r'mochi|fliplineads|googletag|google-analytics|gamedistribution|cdn\.fbrq|poki|crazygames|doubleclick|adsbygoogle|gamemonetize|cpmstar|kongregate|armorgames|newgrounds|facebook|unityads|unity3d\.com|analytics|yandex|gstatic|googleapis|null\.js', re.I)
def real_net(b): return [n for n in (b or {}).get('netfail') or [] if not AD.search(n)]
groups = collections.defaultdict(list)
for s, r in sorted(rows.items()):
    v = r.get('verdict'); b = r.get('boot') or {}
    eng = 'flash' if b.get('ruffle') else 'unity' if b.get('unity') else 'html5'
    st = ((r.get('save') or {}).get('stats')) or {}
    r['_eng'] = eng; r['_net'] = real_net(b); r['_items'] = (st.get('lsKeys') or 0) + (st.get('records') or 0)
    groups[v].append(s)
print(f"{len(rows)} games")
for v, l in sorted(groups.items(), key=lambda x: -len(x[1])): print(f"\n## {v} ({len(l)})\n" + ", ".join(l))
print("\n## engines:", dict(collections.Counter(r['_eng'] for r in rows.values())))
print("\n## not alive at boot:", ", ".join(s for s, r in sorted(rows.items()) if r.get('ready') and not r.get('alive')))
print("\n## missing files (non-ad):")
for s, r in sorted(rows.items()):
    if r['_net']: print(f"  {s}: {r['_net'][:3]}")
print("\n## restore warnings / problems:")
for s, r in sorted(rows.items()):
    rs = r.get('restore') or {}
    if rs.get('problems') or rs.get('warnings'): print(f"  {s}: {rs.get('problems')} {rs.get('warnings')}")
print("\n## save problems / extra storage (caches, opfs):")
for s, r in sorted(rows.items()):
    sv = r.get('save') or {}; ex = sv.get('extra') or {}
    if sv.get('problems') or ex.get('caches') or ex.get('opfs'): print(f"  {s}: problems={sv.get('problems')} caches={ex.get('caches')} opfs={ex.get('opfs')}")
print("\n## differs after restore:")
for s, r in sorted(rows.items()):
    if str(r.get('verdict')).startswith('DIFFERS') or r.get('verdict') in ('COMPARE-FAILED', 'RESTORED-BUT-NOLOAD', 'RESTORE-FAILED'):
        print(f"  {s}: {r.get('verdict')} control={r.get('control')} unexpected={r.get('unexpected')} reboot_ready={(r.get('reboot') or {}).get('ready')}")
print("\n## biggest saves:")
for s, r in sorted(rows.items(), key=lambda x: -(((x[1].get('save') or {}).get('stats') or {}).get('bytes') or 0))[:10]:
    print(f"  {s}: {((r.get('save') or {}).get('stats') or {}).get('bytes')} bytes")
json.dump({s: {k: r.get(k) for k in ('verdict', '_eng', '_items', 'alive')} for s, r in rows.items()}, open('results/summary.json', 'w'))
