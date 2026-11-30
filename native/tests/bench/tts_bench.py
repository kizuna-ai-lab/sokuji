"""Measures speech cards the way Handy measures recognizers (spec §8), into results.json next to this file, and renders
src/lib/local-inference/native/ttsBenchmarks.json (Handy's catalog format) from it.

  accuracy --cards <ids|all> [--precisions all|default|q8_0,…] [--n 20] [--device cpu|vulkan|metal] [--recognizer handy|soniox]
  speed    --cards <ids|all> --machine <name> [--device …]       (every graded precision; GPU, then --device cpu)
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
import urllib.error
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


def resolve_url(repo: str, path: str, revision) -> str:
    """The hub's download URL; each path segment quoted (GLM-TTS's folder is 'Text to audio (TTS)')."""
    import urllib.parse
    return f"https://huggingface.co/{repo}/resolve/{revision or 'main'}/" + '/'.join(urllib.parse.quote(p, safe='') for p in path.split('/'))


def fetch(repo: str, path: str, revision) -> pathlib.Path:
    dest = CACHE / 'models' / f"{repo.replace('/', '--')}@{revision or 'main'}" / path
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        url = resolve_url(repo, path, revision)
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
        # '/…' is a repo-root path (miotts's MioCodec, in a sibling folder); anything else sits next to the GGUF.
        fetch(repo, extra[1:] if extra.startswith('/') else near + extra, rung['revision'])
    return gguf


def recognizer(lang: str):
    table = json.loads((HERE / 'recognizers.json').read_text())
    r = table.get(lang)
    return None if r is None else fetch(r['repo'], r['file'], None)


# ------------------------------------------------------------------------------------------------------------- soniox

SONIOX_MODEL = 'stt-async-v6'
SONIOX_HOST = 'https://api.soniox.com'
# stt-async-v6's languages (GET /v1/models, 2026-11-28). Not here: Burmese, Khmer, Lao (Handy's recognizer scores
# them) and Cantonese (its Chinese gave a correct Cantonese model 52 %: unmeasured).
SONIOX_LANGS = frozenset('af ar az be bg bn bs ca cs cy da de el en es et eu fa fi fr gl gu he hi hr hu id it ja kk kn ko '
                         'lt lv mk ml mr ms nl no pa pl pt ro ru sk sl sq sr sv sw ta te th tl tr uk ur vi zh'.split())


def choose_recognizer(requested: str, lang: str, handy_table: dict):
    """'soniox' or 'handy' for `lang` when `requested` ('soniox'/'handy') is asked for, or None (unmeasured)."""
    if requested.startswith('soniox') and lang in SONIOX_LANGS:
        return 'soniox'
    return 'handy' if lang in handy_table else None


def soniox_key() -> str:
    """SONIOX_API_KEY, else the file SK_BENCH_SONIOX_KEY_FILE names (default ~/.config/eval-keys/soniox-key)."""
    if os.environ.get('SONIOX_API_KEY'):
        return os.environ['SONIOX_API_KEY'].strip()
    path = os.environ.get('SK_BENCH_SONIOX_KEY_FILE') or str(pathlib.Path.home() / '.config' / 'eval-keys' / 'soniox-key')
    return pathlib.Path(path).read_text().strip()


def soniox_http(key: str):
    """One Soniox REST call: (method, path, json_body=None, form=None) → (status, answer or None)."""
    def call(method, path, json_body=None, form=None):
        headers = {'Authorization': f'Bearer {key}'}
        data = None
        if json_body is not None:
            data = json.dumps(json_body).encode()
            headers['Content-Type'] = 'application/json'
        elif form is not None:
            name, payload, ctype = form
            boundary = 'skbench' + os.urandom(8).hex()
            data = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\n'
                    f'Content-Type: {ctype}\r\n\r\n').encode() + payload + f'\r\n--{boundary}--\r\n'.encode()
            headers['Content-Type'] = f'multipart/form-data; boundary={boundary}'
        req = urllib.request.Request(SONIOX_HOST + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                body = r.read()
                return r.status, (json.loads(body) if body else None)
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.loads(e.read() or b'{}')
            except ValueError:
                return e.code, None
    return call


def _wav16k(pcm) -> bytes:
    import io
    import wave
    import numpy as np
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes((np.clip(pcm, -1.0, 1.0) * 32767).astype('<i2').tobytes())
    return buf.getvalue()


def soniox_run(pcm16k, lang: str, api, sleep=time.sleep, key: str = '', timeout_s: float = 600) -> str:
    """One clip's transcript from Soniox's async API: upload, transcribe with the language hint, poll, fetch; the file
    and the transcription are deleted whatever happens. A refusal raises RuntimeError without the key in it."""
    def check(status, answer, what):
        if status >= 300:
            said = str((answer or {}).get('message') or (answer or {}).get('error_message') or '')
            raise RuntimeError(f'soniox {what}: {status} {said.replace(key, "[key]") if key else said}'[:300])
        return answer
    file_id = transcription_id = None
    try:
        file_id = check(*api('POST', '/v1/files', form=('clip.wav', _wav16k(pcm16k), 'audio/wav')), 'upload')['id']
        transcription_id = check(*api('POST', '/v1/transcriptions', json_body={
            'model': SONIOX_MODEL, 'file_id': file_id, 'language_hints': [lang]}), 'transcribe')['id']
        waited = 0.0
        while True:
            state = check(*api('GET', f'/v1/transcriptions/{transcription_id}'), 'poll')
            if state.get('status') == 'completed':
                break
            if state.get('status') == 'error':
                raise RuntimeError(f"soniox transcription failed: {state.get('error_type', '')}")
            if waited > timeout_s:
                raise RuntimeError('soniox transcription timed out')
            sleep(1.0)
            waited += 1.0
        answer = check(*api('GET', f'/v1/transcriptions/{transcription_id}/transcript'), 'transcript')
        return ''.join(t.get('text', '') for t in (answer or {}).get('tokens', []))
    finally:
        if file_id:
            api('DELETE', f'/v1/files/{file_id}')
        if transcription_id:
            for _ in range(12):   # still processing after a failure: ask again
                status, _a = api('DELETE', f'/v1/transcriptions/{transcription_id}')
                if status < 300 or status == 404:
                    break
                sleep(5.0)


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


# The app sets a built-in voice at load only for these (electron/engine/catalog/tts.ts NEEDS_A_VOICE_FAMILIES): a
# family that cannot speak without one. Every other named-voice family speaks its own default until the user picks.
DEFAULT_PRESET_FAMILIES = {'pocket_tts'}


def voice_plan(card: dict, presets: list):
    """How the app speaks with `card` before the user picks a voice: ('preset', name), ('clip', None) or ('bare', None)."""
    if card['voiceRequired']:
        return ('clip', None)
    if card['family'] in DEFAULT_PRESET_FAMILIES:   # cannot speak without a voice: its first preset, else a clip
        return ('preset', presets[0]) if presets else ('clip', None)
    return ('bare', None)


def _voice(model, card: dict, np):
    """The voice the app would use (voice_plan): a family that needs a clip clones JFK (with his words)."""
    kind, name = voice_plan(card, model.presets() if not card['voiceRequired'] else [])
    if kind == 'preset':
        model.set_preset(name)
        return
    if kind == 'bare':
        return
    import wave
    jfk = next(REPO.glob('native/build/*/_deps/transcribe-src/samples/jfk.wav'))
    with wave.open(str(jfk)) as w:
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
        model.set_voice(np.ascontiguousarray(pcm), w.getframerate(), ref_text=JFK_TEXT)


def transcribe_all(run, audio: list, lang: str, workers: int = 1):
    """Each clip's transcript, and how many the recognizer refused as repetitive. Its decoder stops when its own output
    starts repeating: on babble, so that clip is a transcript of nothing and counts against the speech model. Any other
    recognizer failure raises (the cell is missing, never a bad score)."""
    def one(a):
        try:
            return run(a, lang).strip(), 0
        except RuntimeError as e:
            if 'output repetition' not in str(e):
                raise
            return '', 1
    if workers > 1:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(workers) as pool:
            got = list(pool.map(one, audio))
    else:
        got = [one(a) for a in audio]
    return [h for h, _ in got], sum(r for _, r in got)


def _to16k(np, pcm, rate):
    pcm = pcm.mean(axis=1) if pcm.ndim > 1 else pcm
    n = int(len(pcm) * 16000 / rate)
    return np.interp(np.linspace(0, len(pcm) - 1, n), np.arange(len(pcm)), pcm).astype(np.float32)


def cell(args: dict) -> dict:
    import numpy as np
    sys.path.insert(0, str(REPO / 'native' / 'python'))
    import sokuji_native as sk
    sk.init(n_threads=cell_threads(args.get('device', 'cpu'), args.get('kind', 'accuracy')))
    card, quant, lang = args['card'], args['quant'], args.get('lang')
    requested = args.get('recognizer', 'handy')
    use = choose_recognizer(requested, lang, json.loads((HERE / 'recognizers.json').read_text())) if args['kind'] == 'accuracy' else None
    if args['kind'] == 'accuracy' and use is None:
        return {'missing': f'no recognizer for {lang}'}   # before loading the speech model, not after
    soniox = use == 'soniox'
    asr_path = recognizer(lang) if use == 'handy' else None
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
        if runaway(len(pcm) / rate, text):
            return {'missing': f'runaway: {len(pcm) / rate:.0f} s of audio for {len(text)} characters'}
        return {'speech_s': len(pcm) / rate, 'compute_s': spent, 'performance': (len(pcm) / rate) / spent}
    refs = fleurs.sample_sentences(lang, args['n'])
    audio = []
    for text in refs:
        pcm, rate = model.synth(text, language=lang)
        audio.append(_to16k(np, pcm, rate))
    model.unload()
    if soniox:
        key = soniox_key()
        api = soniox_http(key)
        hyps, refused = transcribe_all(lambda a, l: soniox_run(a[: 16000 * 30], l, api, key=key), audio, lang, workers=5)
    else:
        asr = sk.asr_load(str(asr_path), _device(sk, 'cpu'))
        hyps, refused = transcribe_all(lambda a, l: asr.run(a[: 16000 * 30], l), audio, lang)
        asr.unload()
    out = score(lang, refs, hyps)
    out['recognizer'] = f'soniox:{SONIOX_MODEL}' if soniox else 'handy'
    out['recognizerRequested'] = requested
    out['nRequested'] = args['n']
    out['device'] = args['device']
    if refused:
        out['asrRefused'] = refused
    return out


def run_cells(cells: list, run, jobs: int, on_done) -> None:
    """Runs `run(cell)` for every cell, `jobs` at a time (each cell is its own process, so they overlap for real), and
    calls `on_done(cell, result)` on this thread as each finishes: results and their saving never race."""
    if jobs <= 1:
        for c in cells:
            on_done(c, run(c))
        return
    from concurrent.futures import ThreadPoolExecutor, as_completed
    with ThreadPoolExecutor(jobs) as pool:
        futures = {pool.submit(run, c): c for c in cells}
        for f in as_completed(futures):
            on_done(futures[f], f.result())


def cell_minutes() -> float:
    """A cell's wall-clock limit (owner, 2026-11-29: never keep the machine busy all night on a stuck cell)."""
    return float(os.environ.get('SK_BENCH_CELL_MINUTES', '30'))


def cell_threads(device: str, kind: str = 'accuracy') -> int:
    """Threads a cell gives the library (0 = its own choice): an accuracy cell on the CPU is capped so it leaves the
    machine usable; a speed cell times what the app does, so it always gets the library's own count."""
    return int(os.environ.get('SK_BENCH_THREADS', '8')) if device == 'cpu' and kind == 'accuracy' else 0


def run_cell(args: dict) -> dict:
    limit = cell_minutes()
    try:
        p = subprocess.run([sys.executable, __file__, '_cell', json.dumps(args)], capture_output=True, text=True,
                           env=os.environ, timeout=limit * 60)
    except subprocess.TimeoutExpired:
        return {'missing': f'timed out after {limit:g} min'}
    return parse_cell_output(p.returncode, p.stdout, p.stderr)


# ---------------------------------------------------------------------------------------------------------- results

def pending_langs(entry: dict, langs: list, n: int, device: str, recognizer: str = 'handy') -> list:
    """The languages of `entry` still to measure at `n` sentences on `device` by `recognizer`: a cell already scored
    that way is kept (a killed run restarts where it stopped); a missing cell, or one scored another way, is measured
    again — results are keyed by card and precision only. A cell from before cells recorded their recognizer was
    scored by Handy's."""
    done = entry.get('accuracy', {})
    def same(c):
        return ('error' in c and c.get('nRequested') == n and c.get('device') == device
                and c.get('recognizerRequested', c.get('recognizer', 'handy')) == recognizer)
    return [l for l in langs if not same(done.get(l, {}))]


def runaway(speech_s: float, text: str) -> bool:
    """Audio over three times what `text` needs (15 characters a second, 10 s at least): the model babbled past the
    end, and its timing would read as a fast model."""
    return speech_s > 3 * max(10.0, len(text) / 15.0)


def speed_quants(card: dict, results: dict) -> list:
    """The precisions to time: every one `card` has a scored accuracy cell at (the renderer recommends one of them,
    ttsBenchmarks.ts measuredQuant), in the card's rung order; audio.cpp's default when none is graded yet."""
    graded = [r['quant'] for r in card['rungs']
              if any('error' in c for c in results.get(f"{card['id']}@{r['quant']}", {}).get('accuracy', {}).values())]
    return graded or [card['defaultQuant']]


def record_speed(entry: dict, tier: str, got: dict) -> None:
    """A cell's speed into `entry`: a failed timing (runaway, crash) removes an earlier run's figure, never keeps it."""
    if 'performance' in got:
        entry['performance'][tier] = round(got['performance'], 3)
    else:
        entry['performance'].pop(tier, None)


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
    ap.add_argument('--jobs', type=int, default=1,
                    help='accuracy cells at once (each its own process and model); speed always runs one at a time')
    ap.add_argument('--recognizer', choices=['handy', 'soniox'], default='handy',
                    help="handy: the recognizer Handy grades best per language (recognizers.json); soniox: Soniox's async model")
    a = ap.parse_args()
    results = load_results()
    if a.mode == 'render':
        save_and_render(results)
        return
    allc = cards()
    chosen = allc if a.cards == 'all' else [c for c in allc if c['id'] in a.cards.split(',')]
    if a.mode == 'accuracy':
        rec = f'soniox:{SONIOX_MODEL}' if a.recognizer == 'soniox' else 'handy'
        cells = []
        for card in chosen:
            langs = a.langs.split(',') if a.langs else card_langs(card)
            quants = [r['quant'] for r in card['rungs']] if a.precisions == 'all' else (
                [card['defaultQuant']] if a.precisions == 'default' else a.precisions.split(','))
            for quant in quants:
                entry = results.setdefault(f"{card['id']}@{quant}", {'languages': card_langs(card), 'accuracy': {}, 'performance': {}})
                for lang in pending_langs(entry, langs, a.n, a.device, rec):
                    cells.append({'kind': 'accuracy', 'card': card, 'quant': quant, 'lang': lang, 'n': a.n,
                                  'device': a.device, 'recognizer': rec})

        def done(cell_args, got):
            key = f"{cell_args['card']['id']}@{cell_args['quant']}"
            results[key]['accuracy'][cell_args['lang']] = got
            print(f"{key:40} {cell_args['lang']:4} {got.get('error', got.get('missing'))}", flush=True)
            save_and_render(results)   # every cell: a killed run loses only the cells it was in

        run_cells(cells, run_cell, a.jobs, done)
        save_and_render(results)
        return
    for card in chosen:
        langs = a.langs.split(',') if a.langs else card_langs(card)
        quants = [r['quant'] for r in card['rungs']] if a.precisions == 'all' else (
            [card['defaultQuant']] if a.precisions == 'default' else a.precisions.split(','))
        if a.mode == 'speed':
            quants = speed_quants(card, results)
            if a.machine:
                results['_machine'] = a.machine
        for quant in quants:
            key = f"{card['id']}@{quant}"
            entry = results.setdefault(key, {'languages': card_langs(card), 'accuracy': {}, 'performance': {}})
            tier = 'cpu' if a.device == 'cpu' else 'accelerated'
            got = run_cell({'kind': 'speed', 'card': card, 'quant': quant, 'lang': card_langs(card)[0] if 'en' not in card_langs(card) else 'en', 'device': a.device})
            record_speed(entry, tier, got)
            print(f"{key:40} {tier:11} {got}", flush=True)
            save_and_render(results)


if __name__ == '__main__':
    main()
