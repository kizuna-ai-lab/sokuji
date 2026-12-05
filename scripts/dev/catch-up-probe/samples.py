"""Encode the capability-test audio as mono Ogg Opus samples (libsndfile default bitrate) into a directory. usage: samples.py <capab dir> <out dir>"""
import sys, os, json, glob, numpy as np, soundfile as sf
D, O = sys.argv[1:3]; os.makedirs(O, exist_ok=True)
def rd(f):
    x, sr = sf.read(f); return (x.mean(1) if x.ndim > 1 else x), sr
def wr(name, x, sr):
    sf.write(os.path.join(O, name + '.ogg'), x, sr, format='OGG', subtype='OPUS')
for name, src in [
  ('openai-realtime_speed-1.0', 'openai-realtime-t1-speed1.0.wav'), ('openai-realtime_speed-1.5', 'openai-realtime-t3-speed1.5.wav'),
  ('openai-live_baseline-no-speed-field', 'openai-live-baseline.wav'), ('openai-translate_baseline-no-speed-field', 'openai-translate-baseline.wav'),
  ('gemini-dialogue_normal', 'gemini-dlg-baseline.wav'), ('gemini-dialogue_instruction-fast', 'gemini-dlg-instruction-fast.wav'),
  ('qwen_normal', 'qwen-baseline-b.wav'), ('qwen_speech_rate-2.0', 'qwen-audio.output.speech_rate=2.0.wav'),
  ('soniox-tts_speed-1.0', 'soniox-tts-s1.0.wav'), ('soniox-tts_speed-1.3', 'soniox-tts-s1.3.wav')]:
    f = os.path.join(D, src)
    if os.path.exists(f): x, sr = rd(f); wr(name, x, sr)
    else: print('missing', src)
for tag, nm in (('default', 'normal'), ('100', 'speech_rate-100'), ('-50', 'speech_rate--50')):
    parts = [rd(f) for f in sorted(glob.glob(os.path.join(D, f'ast2-sample-{tag}-s?.ogg')))]
    if parts: wr(f'ast2_{nm}', np.concatenate([p[0] for p in parts]), parts[0][1])
# palabra: split by pass
with open(os.path.join(D, 'palabra.jsonl')) as fh: lines = [json.loads(l) for l in fh]
x, sr = rd(os.path.join(D, 'palabra-palabra-set_task-updates.wav'))
au = [r for r in lines if r.get('type') == 'audio']; edges = [(int(r['l'].split()[1]), r['t']) for r in lines if r.get('type') == 'reply' and r['l'].startswith('pass ') and ('starts' in r['l'])]
cum = 0; pos = []
for r in au: pos.append((r['t'], cum)); cum += int(round(r['dur'] * sr))
def at(t):
    for tt, c in pos:
        if tt >= t: return c
    return cum
for i, (n, t) in enumerate(edges):
    a = at(t); b = at(edges[i + 1][1]) if i + 1 < len(edges) else cum
    if n in (1, 2, 3, 5): wr(f'palabra_pass{n}_' + {1: 'tempo-1.0', 2: 'tempo-1.35', 3: 'tempo-1.0-after', 5: 'tempo-1.35-again'}[n], x[a:b], sr)
tot = sum(os.path.getsize(f) for f in glob.glob(os.path.join(O, '*'))); print(len(os.listdir(O)), 'files', tot / 1e6, 'MB')
