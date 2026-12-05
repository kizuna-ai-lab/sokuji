"""Delivery speed per response. usage: delivery.py <dir>...  -> markdown rows.
Response = OpenAI Realtime: response.created..response.done; AST2: one TTS sentence (first chunk .. TTSSentenceEnd);
others: a run of voiced chunks (RMS >= 0.002) whose consecutive arrivals are < 0.7 s apart (no response ids on those wires).
Only responses with >= 3 chunks and >= 1 s of audio count (AST2: >= 1 s). ratio = audio s / (last arrival - first arrival).
Latency = first chunk arrival - end of the most recent source utterance (VAD) that ended before it (source speech ends, not the
provider's transcript events: the logs hold none); negative values are not shown (the chunk came during an utterance: streaming)."""
import json, sys, glob, os, statistics as st
def cls(m):
    return 'burst' if m >= 3 else 'faster than real time' if m >= 1.15 else 'paced at real time'
def load(f):
    with open(f) as fh: return [json.loads(l) for l in fh]
rows = []
for D in sys.argv[1:]:
    for jf in sorted(glob.glob(os.path.join(D, '*.jsonl'))):
        name = os.path.basename(jf)[:-6]
        if name.startswith('source') or 'ff' in name.split('-')[-2:][0:1]: pass
        suf = name.rsplit('-', 1)[-1]
        vf = os.path.join(D, f'source-{suf}.vad.json' if suf in ('ja', 'en') else 'source-ja.vad.json')
        if not os.path.exists(vf): continue
        with open(vf) as fh: vad = json.load(fh)['vad']
        ends = [b for a, b in vad]
        recs = load(jf); groups = []
        if name.startswith('ast2'):
            for r in recs:
                if r['type'] == 'audio' and r.get('dur', 0) >= 1.0:
                    span = (r['t'] - r['firstChunkT']) / 1000
                    groups.append((r['firstChunkT'] / 1000, r['dur'], span, 1000))
        elif name.startswith('openai-realtime'):
            cur = None
            for r in recs:
                if r['type'] == 'response.created': cur = []
                elif r['type'] == 'audio' and cur is not None and r['rms'] >= 0.002: cur.append(r)
                elif r['type'] == 'response.done' and cur:
                    groups.append((cur[0]['t'] / 1000, sum(x['dur'] for x in cur), (cur[-1]['t'] - cur[0]['t']) / 1000, len(cur))); cur = None
        else:
            cur = []
            for r in recs:
                if r['type'] != 'audio' or r['rms'] < 0.002: continue
                if cur and r['t'] - cur[-1]['t'] > 700:
                    groups.append((cur[0]['t'] / 1000, sum(x['dur'] for x in cur), (cur[-1]['t'] - cur[0]['t']) / 1000, len(cur))); cur = []
                cur.append(r)
            if cur: groups.append((cur[0]['t'] / 1000, sum(x['dur'] for x in cur), (cur[-1]['t'] - cur[0]['t']) / 1000, len(cur)))
        g = [x for x in groups if x[3] >= 3 and x[1] >= 1.0]
        if not g: rows.append((os.path.basename(D), name, len(groups), 0, None, None, None, None, None)); continue
        ratios = [x[1] / max(x[2], 0.02) for x in g]
        lat = []
        for t, d, sp, n in g:
            # A response that starts inside a source utterance streamed during it: it has no latency after an utterance's end.
            if any(a < t < b for a, b in vad): continue
            prev = [e for e in ends if e <= t]
            if prev: lat.append(t - prev[-1])
        rows.append((os.path.basename(D), name, len(groups), len(g), st.median(ratios), max(ratios), st.median([x[1] for x in g]), st.median(lat) if lat else None, max(lat) if lat else None))
print('| dir | run | responses found | counted | median ratio (x) | max ratio (x) | median response audio s | median first-chunk latency after last utterance end s | max s | class |')
print('|---|---|---|---|---|---|---|---|---|---|')
f = lambda v, p=2: '-' if v is None else f'{v:.{p}f}'
for r in rows:
    print(f'| {r[0]} | {r[1]} | {r[2]} | {r[3]} | {f(r[4])} | {f(r[5])} | {f(r[6],1)} | {f(r[7],1)} | {f(r[8],1)} | {cls(r[4]) if r[4] else "-"} |')
