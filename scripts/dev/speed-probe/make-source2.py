# Round 2 sources: an Edge TTS mp3 -> 0.5 s lead + 24 kHz mono PCM16 wav + VAD json (20 ms frames, RMS>0.01, gaps<0.4 s merged).
import sys, json, wave, numpy as np, soundfile as sf
mp3, out = sys.argv[1], sys.argv[2]
x, sr = sf.read(mp3)
if x.ndim > 1: x = x.mean(1)
t = np.arange(int(len(x) * 24000 / sr)) * sr / 24000
y = np.concatenate([np.zeros(12000), np.interp(t, np.arange(len(x)), x), np.zeros(12000)])
# pauses: any silence (20 ms frames, RMS < 0.01) longer than 0.4 s is shortened to 0.3 s (the brief asks for ~0.3 s sentence pauses)
fr = 480; k = len(y) // fr; q = np.sqrt((y[:k*fr].reshape(k, fr) ** 2).mean(1)) < 0.01
keep = np.ones(k, bool); i = 1  # the 0.5 s lead is left alone
while i < k - 25:
    if q[i]:
        j = i
        while j < k and q[j]: j += 1
        if (j - i) * 0.02 > 0.4: keep[i + 15:j] = False  # keep 0.3 s
        i = j
    else: i += 1
y = np.concatenate([y[:k*fr].reshape(k, fr)[keep].reshape(-1), y[k*fr:]])
pcm = (np.clip(y, -1, 1) * 32767).astype(np.int16)
w = wave.open(out, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000); w.writeframes(pcm.tobytes()); w.close()
f = 480; n = len(pcm) // f
rms = np.array([np.sqrt(np.mean((pcm[i*f:(i+1)*f].astype(float) / 32768) ** 2)) for i in range(n)])
act = rms > 0.01; segs = []; s = None
for i, a in enumerate(act):
    if a and s is None: s = i
    if not a and s is not None: segs.append([s * .02, i * .02]); s = None
if s is not None: segs.append([s * .02, n * .02])
# utterances: gaps >= 0.2 s split (sentence pauses); report
m = []
for a, b in segs:
    if m and a - m[-1][1] < 0.2: m[-1][1] = b
    else: m.append([a, b])
gaps = [m[i+1][0] - m[i][1] for i in range(len(m) - 1)]
with open(out.replace('.wav', '.vad.json'), 'w') as fh: json.dump({'duration': len(pcm) / 24000, 'vad': [[round(a, 2), round(b, 2)] for a, b in m]}, fh)
print(len(pcm) / 24000, len(m), 'max gap', round(max(gaps), 2), 'median gap', round(float(np.median(gaps)), 2)) if gaps else print(len(pcm) / 24000, len(m), 'no gaps (a single utterance)')
