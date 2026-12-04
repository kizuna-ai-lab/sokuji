"""Measures speech cards the way Handy measures recognizers (spec §8), into results.json next to this file, and renders
src/lib/local-inference/native/ttsBenchmarks.json (Handy's catalog format) from it.

  accuracy --cards <ids|all|streaming> [--precisions all|default|q8_0,…] [--n 20] [--device cpu|vulkan|metal]
           [--recognizer handy|soniox] [--mode offline|streaming]   (streaming: its own slot, beside the offline grade)
  speed    --cards <ids|all> --machine <name> [--device …]       (every graded precision; GPU, then --device cpu)
  latency  --cards <ids|streaming> --device cpu|vulkan [--k 20]  (first audio, chunk arrivals, offline wall; + traces)
  cancel   --cards <ids|streaming> --device cpu                  (cancel mid-synth, then synth again: same audio as before?)
  render                                                          (results.json → ttsBenchmarks.json)
  report-streaming                                                (streaming against offline; flagged lines say FLAG)
  merge    --from <side results.json>                             (a side run's latency, cancel, streaming accuracy)

SK_BENCH_RESULTS=<file> runs on its own results file and renders to <file stem>.handy.json beside it; its latency
traces go to <file stem>.latency-traces.json (the main file's to latency-traces.json).

Each (card, precision) runs in its own process: an abort loses that one cell, recorded as missing. Needs
SOKUJI_NATIVE_DIR (a staged native build), the bench venv (README.md), and the network for model files and FLEURS text."""
import argparse
import json
import os
import pathlib
import statistics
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


def traces_for(results: pathlib.Path) -> pathlib.Path:
    """The latency traces beside a results file: latency-traces.json for the main one, <stem>.latency-traces.json for a
    side run's (so a side file copied back beside the main one cannot overwrite the main traces)."""
    if results == HERE / 'results.json':
        return HERE / 'latency-traces.json'
    return results.with_name(results.stem + '.latency-traces.json')


TRACES = traces_for(RESULTS)
JFK_TEXT = 'And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.'
# A card listing ['multi'] is graded in these (the app's main languages).
MULTI_LANGS = ['en', 'zh', 'ja', 'ko', 'es', 'fr', 'de']
# The sample the shipped grades are taken on (accuracy --n 20): streaming accuracy scores a prefix of it.
GRADED_N = 20
# The sentence the app times a speech card with at load (electron/engine/accel/bench.ts, measureRtfTts).
BENCH_TTS_TEXT = 'The weather is lovely today, so I will go for a walk in the park.'
# The app's clip queue (src/lib/audio/clipQueue.ts): a clip continues at the tail while more than two render quanta
# (128 samples at 24 kHz) of it are left, else starts one lead ahead of the clock.
LEAD_MS = 50.0
STARVED_MS = 2 * 128 / 24000 * 1000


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


_CATALOG_IDS = None


def catalog_ids():
    """The ids of the cards that exist, read once (`cards()` starts Node)."""
    global _CATALOG_IDS
    if _CATALOG_IDS is None:
        _CATALOG_IDS = {c['id'] for c in cards()}
    return _CATALOG_IDS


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


# The app's code for a language where Soniox's differs (a card lists Filipino as `fil`; Soniox takes `tl`).
SONIOX_CODE = {'fil': 'tl'}


def soniox_code(lang: str) -> str:
    return SONIOX_CODE.get(lang, lang)


def choose_recognizer(requested: str, lang: str, handy_table: dict):
    """'soniox' or 'handy' for `lang` when `requested` ('soniox'/'handy') is asked for, or None (unmeasured)."""
    if requested.startswith('soniox') and soniox_code(lang) in SONIOX_LANGS:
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
            'model': SONIOX_MODEL, 'file_id': file_id, 'language_hints': [soniox_code(lang)]}), 'transcribe')['id']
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

_SR = dict(zip('абвгдђежзијклљмнњопрстћуфхцчџш', ['a', 'b', 'v', 'g', 'd', 'đ', 'e', 'ž', 'z', 'i', 'j', 'k', 'l', 'lj', 'm', 'n', 'nj',
                                                       'o', 'p', 'r', 's', 't', 'ć', 'u', 'f', 'h', 'c', 'č', 'dž', 'š']))
_SR.update({k.upper(): v.capitalize() for k, v in list(_SR.items())})


def sr_latin(text: str) -> str:
    """Serbian Cyrillic to Latin (the standard 1:1 mapping); text already in Latin passes through."""
    return ''.join(_SR.get(c, c) for c in text)


def score(lang: str, refs: list, hyps: list) -> dict:
    """transcribe.cpp's scoring (scripts/wer/score.py): its normaliser, WER or CER by language, bootstrap CI; percent."""
    import jiwer
    wer_dir = next(REPO.glob('native/build/*/_deps/transcribe-src/scripts/wer'))
    sys.path.insert(0, str(wer_dir))
    from score import bootstrap_error_rate_ci, resolve_metric, resolve_normalizer
    metric = resolve_metric(lang, 'auto')
    norm = resolve_normalizer(lang)
    if lang == 'sr':   # FLEURS is Cyrillic, Soniox answers in Latin: compare in one script
        refs, hyps = [sr_latin(t) for t in refs], [sr_latin(t) for t in hyps]
    pairs = [(norm(r), norm(h)) for r, h in zip(refs, hyps)]
    if metric == 'cer':
        pairs = [(''.join(r.split()), ''.join(h.split())) for r, h in pairs]
    pairs = [(r, h) for r, h in pairs if r.strip()]
    rs, hs = [p[0] for p in pairs], [p[1] for p in pairs]
    fn = jiwer.cer if metric == 'cer' else jiwer.wer
    lo, hi = bootstrap_error_rate_ci(rs, hs, fn)
    return {'error': 100 * fn(rs, hs), 'ciLower': 100 * lo, 'ciUpper': 100 * hi, 'n': len(rs), 'metric': metric}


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


class Capture(list):
    """The non-empty chunks of one streamed synth, and the sample rate they came at."""
    rate = 0


def stream_trace(model, text: str, lang: str, clock=time.perf_counter, capture=None):
    """One streamed synth: ({text, wall_ms, chunks: [[t_ms, d_ms], …]}, pcm, rate). t_ms is when a non-empty chunk
    arrived, from the synth start; d_ms its length (frames ÷ rate). `capture`, a list, keeps each non-empty chunk."""
    chunks = []
    t0 = clock()

    def on_chunk(pcm, rate):
        t = clock()
        if len(pcm):
            chunks.append([round((t - t0) * 1000, 1), round(len(pcm) / rate * 1000, 1)])
            if capture is not None:
                capture.append(pcm)
                capture.rate = rate
        return True

    pcm, rate = model.synth(text, language=lang, on_chunk=on_chunk)
    return {'text': text, 'wall_ms': round((clock() - t0) * 1000, 1), 'chunks': chunks}, pcm, rate


def rtf_load(model, lang: str, clock=time.perf_counter):
    """The rtf the app takes at load (measureRtfTts): wall ÷ audio of one synth of its sentence; None for no audio."""
    t0 = clock()
    pcm, rate = model.synth(BENCH_TTS_TEXT, language=lang)
    spent, audio_s = clock() - t0, len(pcm) / rate
    return round(spent / audio_s, 3) if audio_s > 0 else None


def latency_run(model, lang: str, texts: list, streaming: bool, clock=time.perf_counter, capture=None) -> dict:
    """A latency cell on a loaded, voiced handle, warmed with 'Hello.'. Streaming: the load-time rtf, then each text's
    chunk arrivals (`capture`, a list, keeps the chunks of the first text only). Offline: each text's wall time and
    audio length."""
    model.synth('Hello.', language=lang)
    if streaming:
        return {'lang': lang, 'rtf_load': rtf_load(model, lang, clock),
                'sentences': [stream_trace(model, text, lang, clock, capture if i == 0 else None)[0]
                              for i, text in enumerate(texts)]}
    sentences = []
    for text in texts:
        t0 = clock()
        pcm, rate = model.synth(text, language=lang)
        sentences.append({'wall_ms': round((clock() - t0) * 1000, 1), 'audio_s': round(len(pcm) / rate, 3)})
    return {'lang': lang, 'sentences': sentences}


SEAMS = pathlib.Path(os.environ.get('SK_BENCH_SEAMS') or pathlib.Path.home() / '.cache' / 'sokuji-native-tests' / 'bench' / 'seams')
LONG_TEXT_CHARS = 330   # the text-chunk families split at about 300 characters: this is two chunks


def long_text(lang: str) -> str:
    """FLEURS sentences of `lang` (the latency command's source), joined with a space until at least LONG_TEXT_CHARS."""
    text = ''
    for sentence in latency_texts(lang, 20):
        text = f'{text} {sentence}' if text else sentence
        if len(text) >= LONG_TEXT_CHARS:
            return text
    raise RuntimeError(f'{lang}: FLEURS has too little text for {LONG_TEXT_CHARS} characters ({len(text)} found)')


def cancel_verdict(a, b) -> dict:
    """Whether two runs are the same audio, sample for sample."""
    import numpy as np
    n = min(len(a), len(b))
    diff = float(np.max(np.abs(np.asarray(a[:n], dtype=np.float32) - np.asarray(b[:n], dtype=np.float32)))) if n else 0.0
    return {'same': len(a) == len(b) and diff == 0.0, 'max_diff': diff, 'samples': [len(a), len(b)]}


def cancel_run(model, text: str, lang: str, clock=time.perf_counter) -> dict:
    """A discarded warm-up (a fresh handle's first run may differ: MOSS-TTS-Nano's does), runs A1 and A2, a synth
    cancelled at its first chunk (it must raise status -5), run B. `repeatable`: A1 equals A2 (repeat_max_diff,
    repeat_samples); `same`: B equals A2 (max_diff, samples), the steady state the cancel interrupted, or None when the
    card does not repeat itself (equality cannot judge the cancel then). Plus cancel_ms (first chunk to the raise) and
    chunks_before (chunks delivered before the raise)."""
    model.synth(text, language=lang)
    a1, _ = model.synth(text, language=lang)
    a2, _ = model.synth(text, language=lang)
    seen = []

    def stop(pcm, rate):
        seen.append(clock())
        return False
    try:
        model.synth(text, language=lang, on_chunk=stop)
    except Exception as e:   # NativeError (kept out of this module's imports: the binding loads lazily)
        if getattr(e, 'status', None) != -5:
            return {'missing': f'cancel raised {e!r}, not status -5'}
        raised = clock()
    else:
        return {'missing': 'a cancelled synth did not raise'}
    if not seen:
        return {'missing': 'cancelled before its first chunk'}
    b, _ = model.synth(text, language=lang)
    repeat, after = cancel_verdict(a1, a2), cancel_verdict(a2, b)
    return {'repeatable': repeat['same'], 'same': after['same'] if repeat['same'] else None,
            'max_diff': after['max_diff'], 'samples': after['samples'],
            'repeat_max_diff': repeat['max_diff'], 'repeat_samples': repeat['samples'],
            'cancel_ms': round((raised - seen[0]) * 1000, 1), 'chunks_before': len(seen)}


def save_seam(folder, name: str, chunks: list, rate: int) -> None:
    """A streamed sentence's raw chunks (float32 interleaved, native rate) as <name>.f32 with <name>.json beside it."""
    import numpy as np
    folder = pathlib.Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    channels = chunks[0].shape[1] if chunks[0].ndim > 1 else 1
    np.concatenate([np.ascontiguousarray(c, dtype=np.float32).reshape(-1) for c in chunks]).tofile(folder / f'{name}.f32')
    (folder / f'{name}.json').write_text(json.dumps({'rate': rate, 'channels': channels, 'frames': [len(c) for c in chunks]}))


def cell(args: dict) -> dict:
    card, quant, lang = args['card'], args['quant'], args.get('lang')
    requested = args.get('recognizer', 'handy')
    use = choose_recognizer(requested, lang, json.loads((HERE / 'recognizers.json').read_text())) if args['kind'] == 'accuracy' else None
    if args['kind'] == 'accuracy' and use is None:
        return {'missing': f'no recognizer for {lang}'}   # before loading the speech model, not after
    if args['kind'] == 'accuracy' and lang not in fleurs.FLEURS_CODE:
        return {'missing': f'no FLEURS sample for {lang}'}   # eu, sq: a recognizer but no reference sentences
    import numpy as np
    sys.path.insert(0, str(REPO / 'native' / 'python'))
    import sokuji_native as sk
    sk.init(n_threads=cell_threads(args.get('device', 'cpu'), args.get('kind', 'accuracy')))
    soniox = use == 'soniox'
    asr_path = recognizer(lang) if use == 'handy' else None
    dev = _device(sk, args['device'])
    # Every cell names the way it synthesizes: offline unless it asks to stream. Offline keeps the shipped grades' and
    # speeds' meaning (both measured before speech streamed); only latency and accuracy --mode streaming stream.
    mode = args.get('mode', 'offline')
    load_mode = sk.TTS_MODE_STREAMING if mode == 'streaming' else sk.TTS_MODE_OFFLINE
    model = sk.tts_load(str(rung_files(card, quant)), card['family'], dev, mode=load_mode,
                        **({'language': card['loadLanguage']} if card['loadLanguage'] else {}))
    _voice(model, card, np)
    if args['kind'] == 'cancel':
        got = cancel_run(model, long_text(lang), lang)
        model.unload()
        return got
    if args['kind'] == 'latency':
        kept = Capture() if mode == 'streaming' else None
        got = latency_run(model, lang, latency_texts(lang, args['k']), streaming=mode == 'streaming', capture=kept)
        if kept:   # the seam check reads the first sentence's chunks (seams.ts); only a streamed cell has seams
            tier = 'cpu' if args['device'] == 'cpu' else 'accelerated'
            save_seam(SEAMS, f"{card['id']}@{quant}.{tier}", kept, kept.rate)
        model.unload()
        return got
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
    refs = accuracy_texts(lang, args['n'], mode)
    audio, trace = [], None
    if mode == 'streaming':
        model.synth('Hello.', language=lang)   # warm, as a latency cell is: the trace times a warm handle
        trace = {'family': card['family'], 'lang': lang, 'rtf_load': rtf_load(model, lang), 'sentences': []}
        for text in refs:
            sentence, pcm, rate = stream_trace(model, text, lang)
            trace['sentences'].append({**sentence, 'chars': len(text), 'audio_s': round(len(pcm) / rate, 3)})
            audio.append(_to16k(np, pcm, rate))
    else:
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
    if trace is not None:
        out['trace'] = trace                   # the parent moves it to the traces file (record_accuracy)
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
    machine usable, and so is a cancel cell (a correctness check, not a timing); a speed or latency cell times what the
    app does, so it always gets the library's own count."""
    return int(os.environ.get('SK_BENCH_THREADS', '8')) if device == 'cpu' and kind in ('accuracy', 'cancel') else 0


# The families whose S3Gen decoder reads seed 0 as "pick a random one" (audio.cpp s3gen_runtime.cpp choose_seed).
S3GEN_FAMILIES = ('chatterbox', 'kitten_tts2', 'chatterbox_turbo')


def cell_seed(family: str) -> str:
    """The seed a cell fixes (SOKUJI_TTS_SEED; owner, 2026-12-01: production draws a random one per synthesis): the one
    every measurement was taken with, 0, or 1 for the S3Gen families."""
    return '1' if family in S3GEN_FAMILIES else '0'


def run_cell(args: dict) -> dict:
    limit = cell_minutes()
    # The cell's own process starts with the seed fixed, so the library reads it on every platform (a Windows CRT reads
    # the environment its process started with).
    env = {**os.environ, 'SOKUJI_TTS_SEED': cell_seed(args.get('card', {}).get('family', ''))}
    try:
        p = subprocess.run([sys.executable, __file__, '_cell', json.dumps(args)], capture_output=True, text=True,
                           env=env, timeout=limit * 60)
    except subprocess.TimeoutExpired:
        return {'missing': f'timed out after {limit:g} min'}
    return parse_cell_output(p.returncode, p.stdout, p.stderr)


# ---------------------------------------------------------------------------------------------------------- results

def accuracy_slot(mode: str) -> str:
    """Where an accuracy cell of `mode` is kept: streaming has its own slot, so the offline grade stays the shipped one."""
    return 'accuracy_streaming' if mode == 'streaming' else 'accuracy'


def pending_langs(entry: dict, langs: list, n: int, device: str, recognizer: str = 'handy', mode: str = 'offline') -> list:
    """The languages of `entry` still to measure at `n` sentences on `device` by `recognizer` in `mode`: a cell already
    scored that way is kept (a killed run restarts where it stopped); a missing cell, or one scored another way, is
    measured again — results are keyed by card and precision only. A cell from before cells recorded their recognizer
    was scored by Handy's, and one from before they recorded their mode was offline."""
    done = entry.get(accuracy_slot(mode), {})
    def same(c):
        return ('error' in c and c.get('nRequested') == n and c.get('device') == device
                and c.get('recognizerRequested', c.get('recognizer', 'handy')) == recognizer
                and c.get('mode', 'offline') == mode)
    return [l for l in langs if not same(done.get(l, {}))]


def accuracy_texts(lang: str, n: int, mode: str) -> list:
    """An accuracy cell's sentences. Streaming takes the first `n` of the graded sample, so it compares with the
    offline grade on sentences that grade was taken on."""
    return fleurs.sample_sentences(lang, GRADED_N)[:n] if mode == 'streaming' else fleurs.sample_sentences(lang, n)


def record_accuracy(results: dict, traces: dict, cell_args: dict, got: dict) -> None:
    """A finished accuracy cell into its mode's slot (a scored one stamped with that mode); a streaming cell's trace,
    with each sentence's characters and audio length, into the traces file as "<card>@<quant>/accuracy-<lang>"."""
    key, lang = f"{cell_args['card']['id']}@{cell_args['quant']}", cell_args['lang']
    mode = cell_args.get('mode', 'offline')
    got = dict(got)
    trace = got.pop('trace', None)
    if 'error' in got:
        got['mode'] = mode
    results[key].setdefault(accuracy_slot(mode), {})[lang] = got
    if mode == 'streaming':
        if trace is not None:
            traces[f'{key}/accuracy-{lang}'] = trace
        else:
            traces.pop(f'{key}/accuracy-{lang}', None)   # a dead cell leaves no earlier run's trace behind


def stall_free_start_ms(chunks) -> float:
    """The latest playback start (ms from the synth start) that never runs dry. Chunk i plays at start + Σ_{j<i} d_j,
    and must have arrived by then: start = max_i (t_i − Σ_{j<i} d_j)."""
    start, played = None, 0.0
    for t, d in chunks:
        start = t - played if start is None else max(start, t - played)
        played += d
    return 0.0 if start is None else start


def stall_ms_if_immediate(chunks, lead_ms: float = LEAD_MS) -> float:
    """The silence inside a sentence played as each chunk arrives, scheduled as the app's ClipQueue does: a chunk
    continues at the tail while more than STARVED_MS of it is left, else starts `lead_ms` after it arrives, and that
    fresh start (after the first chunk) leaves a gap."""
    tail, stalled = None, 0.0
    for t, d in chunks:
        if tail is not None and tail > t + STARVED_MS:
            at = tail
        else:
            at = t + lead_ms
            if tail is not None:
                stalled += max(0.0, at - tail)
        tail = at + d
    return stalled


def latency_summary(stream: dict, offline: dict) -> dict:
    """`results[card@quant].latency[tier]` from a latency cell pair: per-sentence medians, every chunk's length, and
    the slowdown (median of streamed wall ÷ offline wall). Either cell dead: missing, which report-streaming flags."""
    for name, got in (('streaming', stream), ('offline', offline)):
        if 'missing' in got:
            return {'missing': f"{name}: {got['missing']}"}
    pairs = list(zip(stream['sentences'], offline['sentences']))
    lengths = [d for s, _ in pairs for _, d in s['chunks']]
    if not lengths:
        return {'missing': 'no audio' if pairs else 'no sentences'}

    def median(f, digits=1):
        return round(statistics.median(f(s, o) for s, o in pairs), digits)

    return {
        'lang': stream['lang'], 'k': len(pairs), 'rtf_load': stream.get('rtf_load'),
        'ttfa_ms': median(lambda s, o: s['chunks'][0][0] if s['chunks'] else s['wall_ms']),
        'wall_ms': median(lambda s, o: s['wall_ms']),
        'offline_wall_ms': median(lambda s, o: o['wall_ms']),
        'audio_s': median(lambda s, o: o['audio_s'], 3),
        'n_chunks': median(lambda s, o: len(s['chunks'])),
        'stall_free_start_ms': median(lambda s, o: stall_free_start_ms(s['chunks'])),
        'stall_ms_if_immediate': median(lambda s, o: stall_ms_if_immediate(s['chunks'])),
        'chunk_ms': {'min': min(lengths), 'median': round(statistics.median(lengths), 1), 'max': max(lengths)},
        'slowdown': median(lambda s, o: s['wall_ms'] / o['wall_ms'], 3),
    }


def record_latency(entry: dict, traces: dict, key: str, tier: str, card: dict, stream: dict, offline: dict) -> dict:
    """A latency cell pair into `entry.latency[tier]`, and its trace into the traces file as "<key>/<tier>"; a dead
    pair replaces an earlier figure and drops its trace."""
    summary = latency_summary(stream, offline)
    entry.setdefault('latency', {})[tier] = summary
    if 'missing' in summary:
        traces.pop(f'{key}/{tier}', None)
    else:
        traces[f'{key}/{tier}'] = {
            'family': card['family'], 'lang': stream['lang'], 'rtf_load': stream.get('rtf_load'),
            'sentences': [{**s, 'offline_wall_ms': o['wall_ms']} for s, o in zip(stream['sentences'], offline['sentences'])]}
    return summary


def streaming_verdict(offline_cell: dict, streaming_cell: dict) -> dict:
    """Whether streaming speaks clearly worse than offline: its error above the offline grade's upper bound (ciUpper;
    a grade from before cells kept it mirrors its lower bound about the error)."""
    if 'ciUpper' in offline_cell:
        upper, source = offline_cell['ciUpper'], 'ciUpper'
    else:
        upper, source = 2 * offline_cell['error'] - offline_cell.get('ciLower', offline_cell['error']), 'mirrored'
    return {'worse': streaming_cell['error'] > upper, 'upper': upper, 'upper_source': source}


def cancel_line(key: str, tier: str, c: dict) -> str:
    """report-streaming's line for a cancel cell (cancel_run). ok only when the run after the cancel is the same audio
    as before it; FLAG when it differs, when the card does not repeat itself so equality cannot judge the cancel (same
    is None: not judged, never a pass), or when the cell died. A cell from before `repeatable` was kept (B compared
    with the first run) reads the same way."""
    if 'missing' in c:
        return f"{key:40} {tier:11} cancel missing ({c['missing']})  FLAG"
    took = f"cancel {c['cancel_ms']:.1f} ms" if 'cancel_ms' in c else 'cancel time not kept'
    if c.get('same') is True:
        return f"{key:40} {tier:11} cancel then resume: the same audio ({took})  ok"
    if c.get('same') is False:
        return f"{key:40} {tier:11} cancel then resume: differs by {c.get('max_diff', float('nan')):.3g} ({took})  FLAG"
    return (f"{key:40} {tier:11} cancel then resume: not judged, the card does not repeat itself "
            f"(two runs differ by {c.get('repeat_max_diff', float('nan')):.3g}; {took})  FLAG")


def streaming_report(results: dict) -> list:
    """report-streaming's lines: each card's latency and cancel cell per tier, and its streaming accuracy per language
    against the offline grade, each with both sample sizes. A line that needs the owner's eye (worse, dead, nothing to
    compare with, a cancel not shown to leave the card clean) ends in FLAG."""
    size = lambda cell: cell.get('n', cell.get('nRequested', '?'))
    lines = []
    for key, r in sorted(results.items()):
        if key.startswith('_'):
            continue
        for tier, s in sorted(r.get('latency', {}).items()):
            if 'missing' in s:
                lines.append(f"{key:40} {tier:11} latency missing ({s['missing']})  FLAG")
            else:
                lines.append(f"{key:40} {tier:11} first audio {s['ttfa_ms']:.0f} ms, stall-free start "
                             f"{s['stall_free_start_ms']:.0f} ms against offline {s['offline_wall_ms']:.0f} ms, "
                             f"{s['stall_ms_if_immediate']:.0f} ms of stalls if played at once, slowdown {s['slowdown']:.2f}")
        for tier, c in sorted(r.get('cancel', {}).items()):
            lines.append(cancel_line(key, tier, c))
        for lang, st in sorted(r.get('accuracy_streaming', {}).items()):
            off = r.get('accuracy', {}).get(lang, {})
            if 'error' not in st:
                lines.append(f"{key:40} {lang:4} streaming missing ({st.get('missing', 'no error')})  FLAG")
            elif 'error' not in off:
                lines.append(f"{key:40} {lang:4} streaming {st['error']:.1f}, no offline grade to compare with  FLAG")
            else:
                v = streaming_verdict(off, st)
                lines.append(f"{key:40} {lang:4} streaming {st['error']:.1f} (n {size(st)}) against offline {off['error']:.1f} "
                             f"(n {size(off)}), upper {v['upper']:.1f} ({v['upper_source']})  {'WORSE  FLAG' if v['worse'] else 'ok'}")
    return lines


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


def load_traces(path=None) -> dict:
    path = path or TRACES
    return json.loads(path.read_text()) if path.exists() else {}


def save_traces(traces: dict, path=None) -> None:
    """The traces, one sentence per line: a chunk list laid out a value per line would run to hundreds of thousands."""
    def entry(e):
        fields = [f'  {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}' for k, v in sorted(e.items()) if k != 'sentences']
        if 'sentences' in e:
            rows = ',\n'.join(f'   {json.dumps(s, ensure_ascii=False, sort_keys=True)}' for s in e['sentences'])
            fields.append(f'  "sentences": [\n{rows}\n  ]')
        return '{\n' + ',\n'.join(fields) + '\n }'
    body = ',\n'.join(f' {json.dumps(k, ensure_ascii=False)}: {entry(traces[k])}' for k in sorted(traces))
    (path or TRACES).write_text('{\n' + body + '\n}\n', encoding='utf-8')


# What a side run (another machine, SK_BENCH_RESULTS) brings back: its grades stay its own. Its speeds (`performance`)
# come back too, tier by tier, but only from the same machine (merge checks).
MERGED_SECTIONS = ('latency', 'cancel', 'accuracy_streaming', 'performance')


def merge_side(results: dict, traces: dict, side: dict, side_traces: dict) -> None:
    """A side run's MERGED_SECTIONS into `results`, cell by cell (the side wins a tier or language both have; the
    main's other tiers and every other section stay), and the trace of every cell it brings (a cell it brings without one drops the main file's)."""
    for key, s in side.items():
        if key.startswith('_'):
            continue
        sections = {name: s[name] for name in MERGED_SECTIONS if s.get(name)}
        if not sections:
            continue
        entry = results.setdefault(key, {'languages': s['languages'], 'accuracy': {}, 'performance': {}})
        for name, cells in sections.items():
            entry.setdefault(name, {}).update(cells)
        for name in ([f'{key}/{tier}' for tier in sections.get('latency', {})]
                     + [f'{key}/accuracy-{lang}' for lang in sections.get('accuracy_streaming', {})]):
            if name in side_traces:
                traces[name] = side_traces[name]
            else:
                traces.pop(name, None)


def merge(side_path) -> None:
    """`merge --from <side results.json>`: the side run (and its traces beside it) into this run's files."""
    side_path = pathlib.Path(side_path)
    if side_path.resolve() == pathlib.Path(RESULTS).resolve():
        raise RuntimeError(f'merge: {side_path} is this run\'s own results file; --from takes a side run\'s')
    results, traces = load_results(), load_traces()
    side = json.loads(side_path.read_text())
    known = catalog_ids()
    # A card the catalog dropped is left out first: its cells are not merged, so its speeds must not decide anything.
    side = {k: v for k, v in side.items() if k.startswith('_') or k.split('@')[0] in known}
    def has_speeds(r):
        return any(s.get('performance') for k, s in r.items() if not k.startswith('_'))
    brings_speeds = has_speeds(side)
    # The main's removed cards go too (save_and_render would drop them anyway): their speeds are not data.
    results = {k: v for k, v in results.items() if k.startswith('_') or k.split('@')[0] in known}
    main_has_speeds = has_speeds(results)
    if brings_speeds:   # a speed means a machine: never mix two, never guess one
        main_machine, side_machine = results.get('_machine'), side.get('_machine')
        if not side_machine:
            raise RuntimeError("merge: the side run brings speeds but carries no `_machine`; nothing merged")
        if main_has_speeds and main_machine != side_machine:
            raise RuntimeError(f"merge: this results file's machine is {main_machine!r} but the side run's is "
                             f"{side_machine!r}; nothing merged")
    merge_side(results, traces, side, load_traces(traces_for(side_path)))
    if brings_speeds and not main_has_speeds:
        results['_machine'] = side['_machine']   # the speeds just merged are that machine's
    save_and_render(results)
    save_traces(traces)


def save_and_render(results: dict) -> None:
    """Writes the results and the catalog rendered from them. A key for a card `cards()` no longer lists (one the
    catalog dropped, back in a side file that still held it) is left out of both."""
    known = catalog_ids()
    for key in [k for k in results if not k.startswith('_') and k.split('@')[0] not in known]:
        del results[key]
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


def timing_lang(card: dict) -> str:
    """The language speed and latency time a card in: English when it speaks it, else its first language."""
    langs = card_langs(card)
    return 'en' if 'en' in langs else langs[0]


def latency_texts(lang: str, k: int) -> list:
    """A latency cell's sentences: single FLEURS sentences of 60-150 characters (design §5.6)."""
    return fleurs.sample_sentences(lang, k, min_chars=60, max_chars=150)


def streaming_langs(card: dict, requested: list) -> list:
    """Streaming accuracy's languages for `card`: the requested ones it speaks, else its first (every card asked for
    is measured in something); all of its own when none are requested."""
    langs = card_langs(card)
    if not requested:
        return list(langs)
    return [l for l in requested if l in langs] or langs[:1]


def choose_cards(allc: list, spec: str) -> list:
    """--cards: 'all', 'streaming' (every card that streams), or ids, in catalog order."""
    if spec == 'all':
        return list(allc)
    if spec == 'streaming':
        return [c for c in allc if c['streaming']]
    ids = set(spec.split(','))
    return [c for c in allc if c['id'] in ids]


def latency_cards(chosen: list, device: str) -> list:
    """The cards a latency run times on `device`: on the CPU only those with a CPU deployment (dump-cards.ts cpuTier)."""
    return [c for c in chosen if device != 'cpu' or c['cpuTier']]


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] == '_cell':
        print('CELL ' + json.dumps(cell(json.loads(sys.argv[2]))), flush=True)
        return
    ap = argparse.ArgumentParser()
    ap.add_argument('command', choices=['accuracy', 'speed', 'latency', 'cancel', 'render', 'report-streaming', 'merge'])
    ap.add_argument('--cards', default=None, help="ids, 'all' or 'streaming' (default: all; latency and cancel: streaming)")
    ap.add_argument('--precisions', default='all')
    ap.add_argument('--langs', default='')
    ap.add_argument('--n', type=int, default=GRADED_N)
    ap.add_argument('--k', type=int, default=20, help='latency: sentences per cell')
    ap.add_argument('--device', default='vulkan')
    ap.add_argument('--machine', default='')
    ap.add_argument('--jobs', type=int, default=1,
                    help='accuracy cells at once (each its own process and model); speed and latency run one at a time')
    ap.add_argument('--recognizer', choices=['handy', 'soniox'], default='handy',
                    help="handy: the recognizer Handy grades best per language (recognizers.json); soniox: Soniox's async model")
    ap.add_argument('--mode', choices=['offline', 'streaming'], default='offline',
                    help="accuracy: offline (the shipped grades' meaning) or streaming (streaming cards, accuracy_streaming)")
    ap.add_argument('--from', dest='side', default=None, help='merge: the side run\'s results file')
    a = ap.parse_args()
    if a.command == 'merge':
        if not a.side:
            ap.error('merge needs --from <side results.json>')
        merge(a.side)
        return
    results = load_results()
    if a.command == 'render':
        save_and_render(results)
        return
    if a.command == 'report-streaming':
        print('\n'.join(streaming_report(results)) or 'nothing measured: no latency or accuracy_streaming sections')
        return
    allc = cards()
    chosen = choose_cards(allc, a.cards or ('streaming' if a.command in ('latency', 'cancel') else 'all'))
    tier = 'cpu' if a.device == 'cpu' else 'accelerated'
    if a.command == 'latency':
        traces = load_traces()
        timed = latency_cards(chosen, a.device)
        for card in chosen:
            if card not in timed:
                print(f"{card['id']:40} {tier:11} skipped: no CPU deployment", flush=True)
        for card in timed:
            quant = card['defaultQuant']
            key = f"{card['id']}@{quant}"
            entry = results.setdefault(key, {'languages': card_langs(card), 'accuracy': {}, 'performance': {}})
            base = {'kind': 'latency', 'card': card, 'quant': quant, 'lang': timing_lang(card), 'k': a.k, 'device': a.device}
            stream = run_cell({**base, 'mode': 'streaming'})
            # The offline half only beside a live streaming half: the pair is missing either way.
            offline = run_cell({**base, 'mode': 'offline'}) if 'missing' not in stream else {'missing': 'not run'}
            got = record_latency(entry, traces, key, tier, card, stream, offline)
            print(f"{key:40} {tier:11} {got.get('missing') or {k: got[k] for k in ('ttfa_ms', 'stall_free_start_ms', 'offline_wall_ms', 'slowdown')}}",
                  flush=True)
            save_and_render(results)   # every card: a killed run loses only the card it was in
            save_traces(traces)
        return
    if a.command == 'cancel':
        for card in latency_cards(chosen, a.device):
            quant = card['defaultQuant']
            key = f"{card['id']}@{quant}"
            entry = results.setdefault(key, {'languages': card_langs(card), 'accuracy': {}, 'performance': {}})
            got = run_cell({'kind': 'cancel', 'card': card, 'quant': quant, 'lang': timing_lang(card), 'device': a.device,
                            'mode': 'streaming'})
            entry.setdefault('cancel', {})[tier] = got
            print(f"{key:40} {tier:11} {got}", flush=True)
            save_and_render(results)   # every card: a killed run loses only the card it was in
        return
    if a.command == 'accuracy':
        rec = f'soniox:{SONIOX_MODEL}' if a.recognizer == 'soniox' else 'handy'
        streaming = a.mode == 'streaming'
        if streaming:
            chosen = [c for c in chosen if c['streaming']]   # a card that does not stream has no streaming handle
        requested = a.langs.split(',') if a.langs else []
        traces = load_traces() if streaming else {}
        cells = []
        for card in chosen:
            langs = streaming_langs(card, requested) if streaming else (requested or card_langs(card))
            quants = [r['quant'] for r in card['rungs']] if a.precisions == 'all' else (
                [card['defaultQuant']] if a.precisions == 'default' else a.precisions.split(','))
            for quant in quants:
                entry = results.setdefault(f"{card['id']}@{quant}", {'languages': card_langs(card), 'accuracy': {}, 'performance': {}})
                for lang in pending_langs(entry, langs, a.n, a.device, rec, a.mode):
                    cells.append({'kind': 'accuracy', 'card': card, 'quant': quant, 'lang': lang, 'n': a.n,
                                  'device': a.device, 'recognizer': rec, 'mode': a.mode})

        def done(cell_args, got):
            key = f"{cell_args['card']['id']}@{cell_args['quant']}"
            record_accuracy(results, traces, cell_args, got)
            print(f"{key:40} {cell_args['lang']:4} {got.get('error', got.get('missing'))}", flush=True)
            save_and_render(results)   # every cell: a killed run loses only the cells it was in
            if streaming:
                save_traces(traces)

        run_cells(cells, run_cell, a.jobs, done)
        save_and_render(results)
        return
    for card in chosen:
        quants = speed_quants(card, results)
        if a.machine:
            results['_machine'] = a.machine
        for quant in quants:
            key = f"{card['id']}@{quant}"
            entry = results.setdefault(key, {'languages': card_langs(card), 'accuracy': {}, 'performance': {}})
            got = run_cell({'kind': 'speed', 'card': card, 'quant': quant, 'lang': timing_lang(card), 'device': a.device})
            record_speed(entry, tier, got)
            print(f"{key:40} {tier:11} {got}", flush=True)
            save_and_render(results)

if __name__ == '__main__':
    main()
