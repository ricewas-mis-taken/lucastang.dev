#!/usr/bin/env python3 -I
"""Print a compact view of a validation run:  python3 summarize.py results/<run>.jsonl [-v]"""
import json,sys,collections
rows={}
for l in open(sys.argv[1]):
    try: r=json.loads(l)
    except Exception: continue
    if 'slug' in r: rows[r['slug']]=r          # later lines win (re-runs)
c=collections.Counter(r.get('verdict') for r in rows.values())
print(len(rows),'games:',dict(c))
if '-v' in sys.argv:
    for s,r in sorted(rows.items()):
        b=r.get('boot') or {}; sv=r.get('save') or {}; st=sv.get('stats') or {}; k=r.get('kept') or {}
        print(f"{s:28s} {str(r.get('verdict')):20s} alive={r.get('alive')} {'ruffle' if b.get('ruffle') else 'unity' if b.get('unity') else ''} ls={st.get('lsKeys')} rec={st.get('records')} bytes={st.get('bytes')} kept={k.get('same')}/{k.get('total')} miss={k.get('missing')} chg={k.get('changed')} err={len(b.get('errors') or [])} net={len(b.get('netfail') or [])} {r.get('error') or ''}")
