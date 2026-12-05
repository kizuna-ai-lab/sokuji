"""Auto-speed analysis over the probe logs. usage: analyze.py <dir> -> prints a markdown table + per-run notes.
Clip = one audio chunk the provider sent, except chunks with RMS < 0.002 (the app's own noise-floor rule), which are not played.
AST2 clips are whole TTS sentences (the app decodes one Ogg Opus clip per sentence, emitted at TTSSentenceEnd).
Silence for trimming: 10 ms frames with RMS < 0.01 (full scale). Rule (a): within the voiced-chunk stream, a silence run
> 350 ms is compressed to 350 ms; leading silence of the first clip, and for AST2 each clip's leading/trailing silence
> 150 ms, is removed. Rule (b): rate = clamp(1 + 0.5*(backlog-2), 1, 1.35), backlog = unplayed seconds ahead of the clip at enqueue."""
import json, sys, glob, os, wave
import numpy as np
D = sys.argv[1]
LEAD = 0.05
def load_vad(name):
    suf = name.rsplit('-', 1)[-1]
    f = os.path.join(D, f'source-{suf}.vad.json' if suf in ('ja', 'en') else 'source-ja.vad.json')
    with open(f) as fh: v = json.load(fh)
    return v, v['vad'][-1][1], [b for a, b in v['vad']]
THR, FR = 0.01, 0.01

def read_wav(f):
    with wave.open(f) as w:
        x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64) / 32768; return x, w.getframerate()

def silence_runs(x, sr):
    n = int(sr * FR); k = len(x) // n
    if k == 0: return np.zeros(0, bool)
    f = x[:k * n].reshape(k, n); return np.sqrt((f ** 2).mean(1)) < THR

def removals_stream(clips_pcm, sr, edge_trim=False):
    """Per-clip seconds removed by rule (a) on the concatenated stream."""
    lens = [len(c) for c in clips_pcm]; x = np.concatenate(clips_pcm) if clips_pcm else np.zeros(0)
    n = int(sr * FR); sil = silence_runs(x, sr); owner = np.repeat(np.arange(len(lens)), lens)
    rem = np.zeros(len(lens)); i = 0
    while i < len(sil):
        if not sil[i]: i += 1; continue
        j = i
        while j < len(sil) and sil[j]: j += 1
        L = (j - i) * FR; keep = 0.35
        if i == 0 and L > 0.15: cut = L  # leading silence of the first clip
        elif L > keep: cut = L - keep
        else: cut = 0
        # remove from the tail of the run
        left = int(round(cut / FR))
        for fidx in range(j - 1, i - 1, -1):
            if left <= 0: break
            rem[owner[min(fidx * n, len(owner) - 1)]] += FR; left -= 1
        i = j
    return rem

def removals_clip(pcm, sr):
    sil = silence_runs(pcm, sr); k = len(sil); rem = 0.0; i = 0
    while i < k:
        if not sil[i]: i += 1; continue
        j = i
        while j < k and sil[j]: j += 1
        L = (j - i) * FR
        if i == 0 or j == k: rem += L if L > 0.15 else 0
        elif L > 0.35: rem += L - 0.35
        i = j
    return rem

def sim(arr, dur, catch=False):
    prev = 0.0; peak = 0.0; ends = []; starts = []; rates = []
    for a, d in zip(arr, dur):
        backlog = max(0.0, prev - a)
        r = min(1.35, max(1.0, 1 + 0.5 * (backlog - 2))) if catch else 1.0
        s = max(a + LEAD, prev); e = s + d / r
        prev = e; ends.append(e); starts.append(s); rates.append(r); peak = max(peak, e - a)
    return ends, starts, rates, peak

def curve(arr, ends, src_end):
    """Backlog(t) = unplayed audio at time t (playhead end of everything enqueued by t, minus t), sampled every 50 ms.
    Returns (max during the speech i.e. t <= src_end, seconds above 2 s over the whole run)."""
    import bisect
    mx = 0.0; above = 0.0; t = 0.0; T = ends[-1]
    while t < T:
        i = bisect.bisect_right(arr, t) - 1
        b = max(0.0, ends[i] - t) if i >= 0 else 0.0
        if t <= src_end: mx = max(mx, b)
        if b > 2: above += 0.05
        t += 0.05
    return mx, above

def backlog_at(t, arr, ends):
    # playhead-end after everything enqueued by t, minus t
    e = 0.0
    for a, x in zip(arr, ends):
        if a <= t: e = x
    return max(0.0, e - t)

rows = []; notes = []
for jf in sorted(glob.glob(os.path.join(D, '*.jsonl'))):
    name = os.path.basename(jf)[:-6]
    if name.startswith('source'): continue
    vad, src_end, utt_ends = load_vad(name)
    with open(jf) as fh: recs = [json.loads(l) for l in fh]
    aud = [r for r in recs if r['type'] == 'audio']
    if not aud: notes.append(f'{name}: no audio'); continue
    ast = name.startswith('ast2')
    clips = []
    if ast:
        k = 0; missing = []
        for r in aud:
            k += 1; f = os.path.join(D, f'{name}-s{k}.ogg')
            import soundfile as sf
            try: pcm, sr = sf.read(f)
            except Exception: pcm, sr = np.zeros(0), 24000
            if pcm.ndim > 1: pcm = pcm.mean(1)
            if len(pcm) < 24: missing.append(k); continue
            clips.append((r['t'] / 1000, len(pcm) / sr, pcm, sr))
        if missing:
            # A sentence the log names but whose audio is missing or undecodable: the row would understate the run, so it has none.
            notes.append(f'{name}: sentence audio missing or undecodable for s{missing}; run left out'); continue
    else:
        pcmall, sr = read_wav(os.path.join(D, name + '.wav')); off = 0
        for r in aud:
            n = r['bytes'] // 2; seg = pcmall[off:off + n]; off += n
            if r['rms'] >= 0.002: clips.append((r['t'] / 1000, r['dur'], seg, r['rate']))
    if not clips: notes.append(f'{name}: no playable clips'); continue
    arr = [c[0] for c in clips]; dur = [c[1] for c in clips]
    order = np.argsort(arr, kind='stable'); arr = [arr[i] for i in order]; dur = [dur[i] for i in order]; clips = [clips[i] for i in order]
    tot = sum(dur); span = arr[-1] - arr[0]
    # sliding 5 s windows of arrival
    best = 0.0
    for i in range(len(arr)):
        w = sum(d for a, d in zip(arr, dur) if arr[i] <= a < arr[i] + 5); best = max(best, w / 5)
    # trimmed durations
    if ast: rem = [removals_clip(c[2], c[3]) for c in clips]
    else: rem = list(removals_stream([c[2] for c in clips], clips[0][3]))
    tdur = [max(0.01, d - r) for d, r in zip(dur, rem)]
    e1, s1, _, p1 = sim(arr, dur); eA, sA, _, pA = sim(arr, tdur); eB, sB, rB, pB = sim(arr, tdur, True)
    ub = [backlog_at(t, arr, e1) for t in utt_ends]
    c1 = curve(arr, e1, src_end); cB = curve(arr, eB, src_end); cA = curve(arr, eA, src_end)
    rows.append((name, len(clips), tot, span, tot / span if span else 0, best, e1[-1] - src_end, p1, eA[-1] - src_end, pA, eB[-1] - src_end, pB, float(np.median(ub)), max(ub), sum(rem), max(rB), arr[0], c1[0], c1[1], cB[1], eA[-1] - src_end, cA[1]))
print('| run | clips | audio s | arrival span s | arrival rate (x) | max 5 s rate (x) | 1x end lag s | 1x peak backlog s | (a) end lag s | (a) peak s | (a)+(b) end lag s | (a)+(b) peak s | backlog at utt ends med/max (1x) s | trimmed s | max rate | first arrival s | backlog curve max in speech s (1x) | s above 2 s (1x) | s above 2 s ((a)+(b)) | s above 2 s ((a) only) |')
print('|' + '---|' * 21)
for r in rows:
    print(f'| {r[0]} | {r[1]} | {r[2]:.1f} | {r[3]:.1f} | {r[4]:.2f} | {r[5]:.2f} | {r[6]:.1f} | {r[7]:.1f} | {r[8]:.1f} | {r[9]:.1f} | {r[10]:.1f} | {r[11]:.1f} | {r[12]:.1f} / {r[13]:.1f} | {r[14]:.1f} | {r[15]:.2f} | {r[16]:.1f} | {r[17]:.1f} | {r[18]:.1f} | {r[19]:.1f} | {r[21]:.1f} |')
for n in notes: print(n)

