"""Measures speech cards the way Handy measures recognizers (spec §8), into results.json next to this file, and renders
src/lib/local-inference/native/ttsBenchmarks.json (Handy's catalog format) from it.

  accuracy --cards <ids|all> [--precisions all|default|q8_0,…] [--n 20] [--device cpu|vulkan|metal]
  speed    --cards <ids|all> --machine <name> [--device …]       (the recommended precision; GPU, then --device cpu)
  render                                                          (results.json → ttsBenchmarks.json)

SK_BENCH_RESULTS=<file> runs on its own results file and renders to <file stem>.handy.json beside it.

Each (card, precision) runs in its own process: an abort loses that one cell, recorded as missing. Needs
SOKUJI_NATIVE_DIR (a staged native build), the bench venv (README.md), and the network for model files and FLEURS text."""
import argparse
import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(HERE))

import fleurs  # noqa: E402
import handy_schema  # noqa: E402

CACHE = pathlib.Path.home() / '.cache' / 'sokuji-native-tests' / 'bench'
# SK_BENCH_RESULTS: a side run (a per-family check while a long measurement owns results.json) keeps its own results
# and renders beside them, never into the shipped file.
_side = os.environ.get('SK_BENCH_RESULTS')
RESULTS = pathlib.Path(_side) if _side else HERE / 'results.json'
RENDERED = RESULTS.with_suffix('.handy.json') if _side else REPO / 'src' / 'lib' / 'local-inference' / 'native' / 'ttsBenchmarks.json'
JFK_TEXT = 'And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.'
# A card listing ['multi'] is graded in these (the app's main languages).
MULTI_LANGS = ['en', 'zh', 'ja', 'ko', 'es', 'fr', 'de']


def parse_cell_output(returncode: int, stdout: str, stderr: str) -> dict:
    """A cell's result line (`CELL {json}`), or why there is none: a dead cell is missing, never a bad score."""
    for line in reversed(stdout.splitlines()):
        if line.startswith('CELL '):
            return json.loads(line[5:])
    if returncode < 0:
        return {'missing': f'process died (signal {-returncode})'}
    tail = (stderr.strip().splitlines() or ['no output'])[-1]
    return {'missing': f'exit {returncode}: {tail[:200]}'}


# ---------------------------------------------------------------------------------------------------------- catalog / files

def cards() -> list:
    """Every speech card (scripts/tts-catalog/dump-cards.ts), or the list SK_BENCH_CARDS names (written by that script
    on another machine, for one without Node)."""
    if os.environ.get('SK_BENCH_CARDS'):
        return json.loads(pathlib.Path(os.environ['SK_BENCH_CARDS']).read_text())
    out = subprocess.run(['npx', 'tsx', 'scripts/tts-catalog/dump-cards.ts'], cwd=REPO, check=True, capture_output=True, text=True)
    return json.loads(out.stdout)


def fetch(repo: str, path: str, revision) -> pathlib.Path:
    dest = CACHE / 'models' / f"{repo.replace('/', '--')}@{revision or 'main'}" / path
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        url = f"https://huggingface.co/{repo}/resolve/{revision or 'main'}/{path}"
        tmp = dest.with_name(dest.name + '.part')
        with urllib.request.urlopen(url) as r, open(tmp, 'wb') as f:
            while chunk := r.read(1 << 22):
                f.write(chunk)
        tmp.rename(dest)
    return dest


def rung_files(card: dict, quant: str) -> pathlib.Path:
    """Fetches a rung's GGUF, its own files and the card's presets next to it; returns the GGUF's path."""
    rung = next(r for r in card['rungs'] if r['quant'] == quant)
    org, name, path = rung['artifact'].split('/', 2)
    repo = f'{org}/{name}'
    gguf = fetch(repo, path, rung['revision'])
    near = path.rsplit('/', 1)[0] + '/' if '/' in path else ''
    for extra, _ in rung['extraFiles'] + card['extraFiles']:
        fetch(repo, near + extra, rung['revision'])
    return gguf


def recognizer(lang: str):
    table = json.loads((HERE / 'recognizers.json').read_text())
    r = table.get(lang)
    return None if r is None else fetch(r['repo'], r['file'], None)


# ------------------------------------------------------------------------------------------------------------- scoring

def score(lang: str, refs: list, hyps: list) -> dict:
    """transcribe.cpp's scoring (scripts/wer/score.py): its normaliser, WER or CER by language, bootstrap CI; percent."""
    import jiwer
    wer_dir = next(REPO.glob('native/build/*/_deps/transcribe-src/scripts/wer'))
    sys.path.insert(0, str(wer_dir))
    from score import bootstrap_error_rate_ci, resolve_metric, resolve_normalizer
    metric = resolve_metric(lang, 'auto')
    norm = resolve_normalizer(lang)
    pairs = [(norm(r), norm(h)) for r, h in zip(refs, hyps)]
    if metric == 'cer':
        pairs = [(''.join(r.split()), ''.join(h.split())) for r, h in pairs]
    pairs = [(r, h) for r, h in pairs if r.strip()]
    rs, hs = [p[0] for p in pairs], [p[1] for p in pairs]
    fn = jiwer.cer if metric == 'cer' else jiwer.wer
    lo, _ = bootstrap_error_rate_ci(rs, hs, fn)
    return {'error': 100 * fn(rs, hs), 'ciLower': 100 * lo, 'n': len(rs), 'metric': metric}


# ---------------------------------------------------------------------------------------------------------------- cells

def _device(sk, kind: str):
    return next(d for d in sk.devices() if (d.kind == 'cpu') == (kind == 'cpu') and (kind == 'cpu' or d.kind == kind))


def _voice(model, card: dict, np):
    """The voice the app would use: its first built-in voice when it has some (the app sets it at load, e.g. pocket_tts
    which cannot speak without one); a family that needs a clip clones JFK (with his words)."""
    if not card['voiceRequired']:
        presets = model.presets()
        if presets:
            model.set_preset(presets[0])
        return
    import wave
    jfk = next(REPO.glob('native/build/*/_deps/transcribe-src/samples/jfk.wav'))
    with wave.open(str(jfk)) as w:
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
        model.set_voice(np.ascontiguousarray(pcm), w.getframerate(), ref_text=JFK_TEXT)


def transcribe_all(run, audio: list, lang: str):
    """Each clip's transcript, and how many the recognizer refused as repetitive. Its decoder stops when its own output
    starts repeating: on babble, so that clip is a transcript of nothing and counts against the speech model. Any other
    recognizer failure raises (the cell is missing, never a bad score)."""
    hyps, refused = [], 0
    for a in audio:
        try:
            hyps.append(run(a, lang).strip())
        except RuntimeError as e:
            if 'output repetition' not in str(e):
                raise
            hyps.append('')
            refused += 1
    return hyps, refused


def _to16k(np, pcm, rate):
    pcm = pcm.mean(axis=1) if pcm.ndim > 1 else pcm
    n = int(len(pcm) * 16000 / rate)
    return np.interp(np.linspace(0, len(pcm) - 1, n), np.arange(len(pcm)), pcm).astype(np.float32)


def cell(args: dict) -> dict:
    import numpy as np
    sys.path.insert(0, str(REPO / 'native' / 'python'))
    import sokuji_native as sk
    sk.init()
    card, quant, lang = args['card'], args['quant'], args.get('lang')
    asr_path = recognizer(lang) if args['kind'] == 'accuracy' else None
    if args['kind'] == 'accuracy' and asr_path is None:
        return {'missing': f'no recognizer for {lang}'}   # before loading the speech model, not after
    dev = _device(sk, args['device'])
    model = sk.tts_load(str(rung_files(card, quant)), card['family'], dev, **({'language': card['loadLanguage']} if card['loadLanguage'] else {}))
    _voice(model, card, np)
    if args['kind'] == 'speed':
        model.synth('Hello.', language=lang)   # warm
        text = ' '.join(fleurs.sample_sentences(lang, 6))
        t0 = time.perf_counter()
        pcm, rate = model.synth(text, language=lang)
        spent = time.perf_counter() - t0
        model.unload()
        return {'speech_s': len(pcm) / rate, 'compute_s': spent, 'performance': (len(pcm) / rate) / spent}
    refs = fleurs.sample_sentences(lang, args['n'])
    audio = []
    for text in refs:
        pcm, rate = model.synth(text, language=lang)
        audio.append(_to16k(np, pcm, rate))
    model.unload()
    asr = sk.asr_load(str(asr_path), _device(sk, 'cpu'))
    hyps, refused = transcribe_all(lambda a, l: asr.run(a[: 16000 * 30], l), audio, lang)
    asr.unload()
    out = score(lang, refs, hyps)
    out['nRequested'] = args['n']
    out['device'] = args['device']
    if refused:
        out['asrRefused'] = refused
    return out


def run_cell(args: dict) -> dict:
    p = subprocess.run([sys.executable, __file__, '_cell', json.dumps(args)], capture_output=True, text=True, env=os.environ)
    return parse_cell_output(p.returncode, p.stdout, p.stderr)


# ---------------------------------------------------------------------------------------------------------- results

def pending_langs(entry: dict, langs: list, n: int, device: str) -> list:
    """The languages of `entry` still to measure at `n` sentences on `device`: a cell already scored that way is kept
    (a killed run restarts where it stopped); a missing cell, or one scored at another count or on another device,
    is measured again — results are keyed by card and precision, not by device."""
    done = entry.get('accuracy', {})
    return [l for l in langs
            if not ('error' in done.get(l, {}) and done[l].get('nRequested') == n and done[l].get('device') == device)]


def load_results() -> dict:
    return json.loads(RESULTS.read_text()) if RESULTS.exists() else {}


def save_and_render(results: dict) -> None:
    RESULTS.write_text(json.dumps(results, ensure_ascii=False, indent=1, sort_keys=True) + '\n')
    models, rows = [], {}
    for key, r in sorted(results.items()):
        if key.startswith('_'):
            continue
        card, quant = key.split('@')
        models.append({'card': card, 'quant': quant, 'languages': r['languages']})
        acc = {l: c for l, c in r.get('accuracy', {}).items() if 'error' in c}
        rows[(card, quant)] = {'accuracy': acc, 'performance': r.get('performance', {})}
    handy_schema.write_catalog(RENDERED, models, rows, machine=results.get('_machine', 'unmeasured'))


def card_langs(card: dict) -> list:
    return MULTI_LANGS if card['languages'] == ['multi'] else card['languages']


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] == '_cell':
        print('CELL ' + json.dumps(cell(json.loads(sys.argv[2]))), flush=True)
        return
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['accuracy', 'speed', 'render'])
    ap.add_argument('--cards', default='all')
    ap.add_argument('--precisions', default='all')
    ap.add_argument('--langs', default='')
    ap.add_argument('--n', type=int, default=20)
    ap.add_argument('--device', default='vulkan')
    ap.add_argument('--machine', default='')
    a = ap.parse_args()
    results = load_results()
    if a.mode == 'render':
        save_and_render(results)
        return
    allc = cards()
    chosen = allc if a.cards == 'all' else [c for c in allc if c['id'] in a.cards.split(',')]
    for card in chosen:
        langs = a.langs.split(',') if a.langs else card_langs(card)
        quants = [r['quant'] for r in card['rungs']] if a.precisions == 'all' else (
            [card['defaultQuant']] if a.precisions == 'default' else a.precisions.split(','))
        if a.mode == 'speed':
            quants = [results.get(f"_recommended:{card['id']}", card['defaultQuant'])]
            if a.machine:
                results['_machine'] = a.machine
        for quant in quants:
            key = f"{card['id']}@{quant}"
            entry = results.setdefault(key, {'languages': card_langs(card), 'accuracy': {}, 'performance': {}})
            if a.mode == 'accuracy':
                for lang in pending_langs(entry, langs, a.n, a.device):
                    got = run_cell({'kind': 'accuracy', 'card': card, 'quant': quant, 'lang': lang, 'n': a.n, 'device': a.device})
                    entry['accuracy'][lang] = got
                    print(f"{key:40} {lang:4} {got.get('error', got.get('missing'))}", flush=True)
                    save_and_render(results)   # every cell: a killed run loses only the cell it was in
            else:
                tier = 'cpu' if a.device == 'cpu' else 'accelerated'
                got = run_cell({'kind': 'speed', 'card': card, 'quant': quant, 'lang': card_langs(card)[0] if 'en' not in card_langs(card) else 'en', 'device': a.device})
                if 'performance' in got:
                    entry['performance'][tier] = round(got['performance'], 3)
                print(f"{key:40} {tier:11} {got}", flush=True)
            save_and_render(results)


if __name__ == '__main__':
    main()
