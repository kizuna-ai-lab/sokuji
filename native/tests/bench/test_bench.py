"""The measurement harness's model-free parts: sentence sampling, language coverage, the Handy-format writer and how a
dead cell is recorded. Run: <bench venv>/bin/python -m pytest native/tests/bench -q (see README.md)."""
import json
import pytest
import pathlib
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import fleurs  # noqa: E402
import handy_schema  # noqa: E402
import tts_bench  # noqa: E402

REPO = HERE.parents[2]

# Every language a batch-1 card lists (electron/engine/catalog/ttsOverrides.ts + the specs), and the existing cards'.
BATCH1_LANGS = {'zh', 'en', 'ja', 'ko', 'de', 'fr', 'es', 'yue', 'it', 'ru', 'pt', 'nl', 'pl', 'ar', 'tr', 'id', 'vi', 'uk',
                'th', 'ro', 'el', 'cs', 'fi', 'hi', 'da', 'he', 'sv'}


class _EveryCard:
    """The catalog of a test that is not about which cards exist: every id is a card."""
    def __contains__(self, _card_id):
        return True


@pytest.fixture(autouse=True)
def every_id_is_a_card(monkeypatch):
    monkeypatch.setattr(tts_bench, 'catalog_ids', _EveryCard)


def write_tsv(path, rows):
    path.write_text(''.join(f'{i}\t{i}.wav\t{text}\t{text.lower()}\t_\t1\tFEMALE\n' for i, text in rows), encoding='utf-8')


def test_sample_sentences_is_stable_and_sized(tmp_path):
    tsv = tmp_path / 'test.tsv'
    write_tsv(tsv, [(i, f'Sentence number {i} is here.') for i in range(50)])
    a = fleurs.sample_sentences('en', 5, tsv_path=tsv)
    assert a == fleurs.sample_sentences('en', 5, tsv_path=tsv)
    assert len(a) == 5 and len(set(a)) == 5
    assert all(s.startswith('Sentence number') for s in a)


def test_sample_sentences_skips_very_long_sentences(tmp_path):
    tsv = tmp_path / 'test.tsv'
    write_tsv(tsv, [(0, 'x' * 400), (1, 'Short one.'), (2, 'Another short one.')])
    assert set(fleurs.sample_sentences('en', 5, tsv_path=tsv)) == {'Short one.', 'Another short one.'}


def test_fleurs_codes_cover_every_card_language():
    missing = sorted(BATCH1_LANGS - set(fleurs.FLEURS_CODE))
    assert missing == []
    # Every language a speech card lists, read from the catalog itself (voxcpm2's `tl` was missing), has a FLEURS code,
    # except these: FLEURS (google/fleurs README config list) has no sample for them (Fish's long tail, eu and sq). Their accuracy cell is a clean
    # `missing` (test_a_language_without_a_fleurs_sample_is_missing_not_an_error). A new gap must be named here on purpose.
    no_sample = {'bo', 'br', 'eu', 'fo', 'ht', 'la', 'nn', 'sa', 'si', 'sq', 'yi'}
    assert not no_sample & set(fleurs.FLEURS_CODE)
    listed = {l for c in tts_bench.cards() for l in c['languages'] if l != 'multi'}
    assert sorted(listed - set(fleurs.FLEURS_CODE) - no_sample) == []
    assert {l: fleurs.FLEURS_CODE[l] for l in ('as', 'mi', 'ps', 'sd', 'sn', 'yo')} == {
        'as': 'as_in', 'mi': 'mi_nz', 'ps': 'ps_af', 'sd': 'sd_in', 'sn': 'sn_zw', 'yo': 'yo_ng'}
    assert fleurs.FLEURS_CODE['ja'] == 'ja_jp' and fleurs.FLEURS_CODE['zh'] == 'cmn_hans_cn' and fleurs.FLEURS_CODE['yue'] == 'yue_hant_hk'


def test_write_catalog_loads_in_handys_code(tmp_path):
    out = tmp_path / 'tts.json'
    models = [{'card': 'demo-card', 'quant': 'q8_0', 'languages': ['en', 'ja']}]
    results = {('demo-card', 'q8_0'): {'accuracy': {'en': {'error': 3.0, 'ciLower': 2.5}}, 'performance': {'accelerated': 4.0, 'cpu': 1.5}}}
    handy_schema.write_catalog(out, models, results, machine='test-machine')
    node = ("const m=require('@handy-computer/models');"
            f"const c=m.createCatalog(require({json.dumps(str(out))}));"
            "const x=c.getModel('demo-card@q8_0');"
            "console.log(JSON.stringify([c.languageAccuracyGrade(x,'en')?.label, c.modelWaitSeconds(x)]));")
    got = json.loads(subprocess.run(['node', '-e', node], cwd=REPO, check=True, capture_output=True, text=True).stdout)
    assert got[0].startswith('A')
    assert abs(got[1] - 30 / 4.0) < 1e-6


def test_a_dead_cell_is_missing_not_a_bad_score():
    cell = tts_bench.parse_cell_output(returncode=-6, stdout='', stderr='GGML_ASSERT failed')
    assert cell == {'missing': 'process died (signal 6)'}
    ok = tts_bench.parse_cell_output(returncode=0, stdout='noise\nCELL {"error": 4.2, "ciLower": 3.1, "n": 20}\n', stderr='')
    assert ok == {'error': 4.2, 'ciLower': 3.1, 'n': 20}


def test_speech_the_recognizer_finds_repetitive_scores_as_unintelligible():
    """The recognizer stops when its own output starts repeating: on speech the model babbled. That sentence is a
    transcript of nothing (it counts against the model), not a dead cell; any other recognizer error still is one."""
    class Refused(RuntimeError):
        pass

    def run(audio, lang):
        if audio == 'babble':
            raise Refused('sk_asr_run: output repetition: decode stopped when the output began repeating itself (status -6)')
        if audio == 'broken':
            raise Refused('sk_asr_run: backend failed (status -5)')
        return f' {audio} '

    hyps, refused = tts_bench.transcribe_all(run, ['one', 'babble', 'two'], 'ja')
    assert hyps == ['one', '', 'two'] and refused == 1
    try:
        tts_bench.transcribe_all(run, ['one', 'broken'], 'ja')
        assert False, 'a recognizer failure other than repetition must fail the cell'
    except Refused:
        pass


def test_a_side_run_writes_its_own_results(tmp_path):
    """SK_BENCH_RESULTS points a run at its own results file and renders beside it, so a short per-family check can run
    while a long measurement owns results.json and the shipped ttsBenchmarks.json."""
    import importlib
    import os
    os.environ['SK_BENCH_RESULTS'] = str(tmp_path / 'side.json')
    try:
        side = importlib.reload(tts_bench)
        assert side.RESULTS == tmp_path / 'side.json'
        assert side.RENDERED == tmp_path / 'side.handy.json'
    finally:
        del os.environ['SK_BENCH_RESULTS']
        importlib.reload(tts_bench)
    assert tts_bench.RESULTS == HERE / 'results.json'
    assert tts_bench.RENDERED == REPO / 'src' / 'lib' / 'local-inference' / 'native' / 'ttsBenchmarks.json'


def test_a_restarted_run_resumes_where_it_stopped():
    """A long run that is killed keeps every cell it finished (saved after each cell) and, restarted, measures only
    the rest: a cell already scored at the same sample count, on the same device, by the same recognizer is kept; any
    other is redone (results are keyed by card and precision only)."""
    done = {'error': 1.0, 'nRequested': 5, 'device': 'vulkan', 'recognizer': 'handy'}
    entry = {'accuracy': {
        'en': done,
        'fr': {'missing': 'process died (signal 9)'},
        'de': {**done, 'nRequested': 20},
        'ja': {'error': 2.0},                       # measured before cells recorded how
        'es': {**done, 'recognizer': 'soniox:stt-async-v6'},
    }}
    assert tts_bench.pending_langs(entry, ['en', 'fr', 'de', 'ja', 'ko'], 5, 'vulkan', 'handy') == ['fr', 'de', 'ja', 'ko']
    assert tts_bench.pending_langs(entry, ['en', 'de'], 20, 'vulkan', 'handy') == ['en']
    assert tts_bench.pending_langs(entry, ['en'], 5, 'cpu', 'handy') == ['en']
    assert tts_bench.pending_langs(entry, ['en', 'es'], 5, 'vulkan', 'soniox:stt-async-v6') == ['en']
    assert tts_bench.pending_langs({'accuracy': {}}, ['en'], 5, 'cpu', 'handy') == ['en']
    # A cell measured before the recognizer was recorded was scored by Handy's recognizers.
    assert tts_bench.pending_langs({'accuracy': {'en': {k: v for k, v in done.items() if k != 'recognizer'}}}, ['en'], 5, 'vulkan', 'handy') == []


def test_a_machine_without_node_reads_a_dumped_card_list(tmp_path, monkeypatch):
    """The speed machine has no Node: SK_BENCH_CARDS names a JSON list dump-cards.ts wrote on another machine."""
    dump = tmp_path / 'cards.json'
    dump.write_text(json.dumps([{'id': 'a'}, {'id': 'b'}]))
    monkeypatch.setenv('SK_BENCH_CARDS', str(dump))
    monkeypatch.setattr(tts_bench.subprocess, 'run', lambda *a, **k: (_ for _ in ()).throw(AssertionError('ran npx')))
    assert [c['id'] for c in tts_bench.cards()] == ['a', 'b']



class FakeSoniox:
    """Soniox's async REST API as the harness uses it: upload, transcribe, poll, fetch, delete."""
    def __init__(self, statuses=('queued', 'processing', 'completed'), fail=None):
        self.calls, self.statuses, self.fail = [], list(statuses), fail

    def __call__(self, method, path, json_body=None, form=None):
        self.calls.append((method, path, json_body))
        if self.fail and self.fail[0] == (method, path):
            return self.fail[1], {'message': 'refused for key SECRET'}
        if (method, path) == ('POST', '/v1/files'):
            return 201, {'id': 'F1'}
        if (method, path) == ('POST', '/v1/transcriptions'):
            return 201, {'id': 'T1'}
        if (method, path) == ('GET', '/v1/transcriptions/T1'):
            return 200, {'status': self.statuses.pop(0)}
        if (method, path) == ('GET', '/v1/transcriptions/T1/transcript'):
            return 200, {'tokens': [{'text': 'Hello'}, {'text': ' world'}, {'text': '.'}]}
        if method == 'DELETE':
            return 204, None
        raise AssertionError((method, path))


def test_soniox_transcribes_a_clip_and_deletes_what_it_uploaded():
    import numpy as np
    api = FakeSoniox()
    text = tts_bench.soniox_run(np.zeros(1600, dtype=np.float32), 'en', api, sleep=lambda s: None)
    assert text == 'Hello world.'
    create = next(j for m, p, j in api.calls if (m, p) == ('POST', '/v1/transcriptions'))
    assert create['model'] == 'stt-async-v6' and create['file_id'] == 'F1' and create['language_hints'] == ['en']
    assert ('DELETE', '/v1/files/F1', None) in api.calls and ('DELETE', '/v1/transcriptions/T1', None) in api.calls


def test_a_soniox_refusal_fails_the_cell_without_the_key_and_still_cleans_up():
    import numpy as np
    api = FakeSoniox(fail=(('POST', '/v1/transcriptions'), 402))
    try:
        tts_bench.soniox_run(np.zeros(1600, dtype=np.float32), 'en', api, sleep=lambda s: None, key='SECRET')
        assert False, 'a refusal must raise'
    except RuntimeError as e:
        assert '402' in str(e) and 'SECRET' not in str(e)
    assert ('DELETE', '/v1/files/F1', None) in api.calls
    api = FakeSoniox(statuses=('queued', 'error'))
    try:
        tts_bench.soniox_run(np.zeros(1600, dtype=np.float32), 'en', api, sleep=lambda s: None)
        assert False, 'a failed transcription must raise'
    except RuntimeError:
        pass
    assert ('DELETE', '/v1/transcriptions/T1', None) in api.calls


def test_soniox_scores_the_languages_it_knows_and_the_rest_fall_back_or_go_unmeasured():
    """Soniox has no Burmese, Khmer, Lao or Cantonese: a Soniox run scores those with Handy's recognizer where one
    exists, and leaves Cantonese unmeasured (its Chinese gave a correct Cantonese model 52 %) — never a false F."""
    table = {'en': {'model': 'Qwen3-ASR-1.7B'}, 'km': {'model': 'whisper-large-v3-turbo'}}
    assert tts_bench.choose_recognizer('soniox', 'en', table) == 'soniox'
    assert tts_bench.choose_recognizer('soniox', 'km', table) == 'handy'
    assert tts_bench.choose_recognizer('soniox', 'yue', table) is None
    assert tts_bench.choose_recognizer('handy', 'en', table) == 'handy'
    assert tts_bench.choose_recognizer('handy', 'yue', table) is None
    # A fallen-back cell counts as done for the Soniox run that asked for it.
    entry = {'accuracy': {'km': {'error': 9.0, 'nRequested': 20, 'device': 'vulkan', 'recognizer': 'handy',
                                 'recognizerRequested': 'soniox:stt-async-v6'}}}
    assert tts_bench.pending_langs(entry, ['km'], 20, 'vulkan', 'soniox:stt-async-v6') == []


def test_the_harness_speaks_with_the_voice_the_app_uses():
    """The app sets a built-in voice at load only for pocket_tts (catalog NEEDS_A_VOICE_FAMILIES, backend.ts),
    which cannot speak without one; lfm3 and ming3 speak their own default (lfm3: the language's female voice), and a
    family that needs a clip clones one. The harness measures that, not the first preset."""
    assert tts_bench.voice_plan({'family': 'pocket_tts', 'voiceRequired': False}, ['alba', 'azelma']) == ('preset', 'alba')
    assert tts_bench.voice_plan({'family': 'lfm3_audio', 'voiceRequired': False}, ['american_english_female']) == ('bare', None)
    assert tts_bench.voice_plan({'family': 'ming3_tts', 'voiceRequired': False}, ['US_Emma']) == ('bare', None)
    assert tts_bench.voice_plan({'family': 'cosyvoice3', 'voiceRequired': True}, []) == ('clip', None)
    catalog = (REPO / 'electron' / 'engine' / 'catalog' / 'tts.ts').read_text()
    assert "NEEDS_A_VOICE_FAMILIES: ReadonlySet<string> = new Set(['pocket_tts'])" in catalog   # the app's rule, mirrored here
    assert tts_bench.DEFAULT_PRESET_FAMILIES == {'pocket_tts'}


def test_speed_times_every_precision_the_card_was_graded_at():
    """The renderer grades and recommends the smallest precision as accurate as the 16-bit one (ttsBenchmarks.ts
    measuredQuant), which need not be audio.cpp's default: speed times every graded precision, so the pick has a speed."""
    card = {'id': 'ming3-tts-0.5b', 'defaultQuant': 'bf16', 'rungs': [{'quant': 'bf16'}, {'quant': 'q8_0'}]}
    graded = {'ming3-tts-0.5b@bf16': {'accuracy': {'en': {'error': 3.0}}}, 'ming3-tts-0.5b@q8_0': {'accuracy': {'en': {'error': 3.1}}},
              'other@q8_0': {'accuracy': {'en': {'error': 1.0}}}}
    assert tts_bench.speed_quants(card, graded) == ['bf16', 'q8_0']
    assert tts_bench.speed_quants(card, {'ming3-tts-0.5b@q8_0': {'accuracy': {'en': {'missing': 'x'}}}}) == ['bf16']   # nothing graded
    assert tts_bench.speed_quants(card, {}) == ['bf16']


def test_a_family_that_needs_a_voice_but_has_no_preset_clones_one():
    """pocket_tts cannot speak without a voice; its English card ships presets, de/es/it/pt ship none, so the user (and
    the harness) must give a clip."""
    assert tts_bench.voice_plan({'family': 'pocket_tts', 'voiceRequired': False}, []) == ('clip', None)


def test_speech_that_runs_away_is_no_speed():
    """A model that babbles past the end (qwen3-tts: 655 s of audio for about 30 s of text) would read as a fast one: a
    timing whose audio is over three times what the text needs is recorded missing, not as a speed."""
    text = 'x' * 450                                          # about 30 s of speech at 15 characters a second
    assert tts_bench.runaway(655.0, text) is True
    assert tts_bench.runaway(48.0, text) is False
    assert tts_bench.runaway(5.0, 'Hi.') is False             # a short text keeps a floor


def test_a_failed_timing_replaces_an_earlier_one():
    """A re-run that finds the model runs away must not leave the first run's (runaway-inflated) speed behind."""
    entry = {'performance': {'accelerated': 3.39, 'cpu': 0.58}}
    tts_bench.record_speed(entry, 'accelerated', {'missing': 'runaway: 655 s of audio for 758 characters'})
    assert entry['performance'] == {'cpu': 0.58}
    tts_bench.record_speed(entry, 'cpu', {'speech_s': 43.0, 'compute_s': 55.7, 'performance': 0.7716})
    assert entry['performance'] == {'cpu': 0.772}


def test_a_language_handy_names_differently_is_graded(tmp_path):
    """Handy keys Norwegian as nb and Tagalog as fil (languageIdentity): voxcpm2's `no`/`tl` results must be written
    under Handy's code, or the grade reads "not measured" beside a measured error."""
    out = tmp_path / 'tts.json'
    models = [{'card': 'demo-card', 'quant': 'q8_0', 'languages': ['no', 'tl']}]
    results = {('demo-card', 'q8_0'): {'accuracy': {'no': {'error': 3.0}, 'tl': {'error': 4.0}}, 'performance': {'accelerated': 4.0}}}
    handy_schema.write_catalog(out, models, results, machine='m')
    node = ("const m=require('@handy-computer/models');"
            f"const c=m.createCatalog(require({json.dumps(str(out))}));"
            "const x=c.getModel('demo-card@q8_0');"
            "console.log(JSON.stringify(['no','tl'].map((l)=>c.languageAccuracyGrade(x,l)?.label)));")
    got = json.loads(subprocess.run(['node', '-e', node], cwd=REPO, check=True, capture_output=True, text=True).stdout)
    assert all(g is not None for g in got), got


def test_cells_run_in_parallel_and_report_one_at_a_time():
    """--jobs N runs N cells at once (each its own process); results come back on the caller's thread, one at a time."""
    import threading
    import time
    live, peak, lock, main = [0], [0], threading.Lock(), threading.current_thread()

    def run(args):
        with lock:
            live[0] += 1
            peak[0] = max(peak[0], live[0])
        time.sleep(0.05)
        with lock:
            live[0] -= 1
        return {'error': float(args['i'])}

    got = []
    tts_bench.run_cells([{'i': i} for i in range(7)], run, jobs=3,
                        on_done=lambda a, r: got.append((a['i'], r['error'], threading.current_thread() is main)))
    assert peak[0] == 3
    assert sorted(i for i, _, _ in got) == list(range(7))
    assert all(e == float(i) for i, e, _ in got) and all(on_main for _, _, on_main in got)


def test_one_job_keeps_the_old_order():
    order = []
    tts_bench.run_cells([{'i': i} for i in range(4)], lambda a: {}, jobs=1, on_done=lambda a, r: order.append(a['i']))
    assert order == [0, 1, 2, 3]


def test_a_companion_named_from_the_repo_root_is_fetched_from_there(monkeypatch):
    """miotts's MioCodec sits in a sibling folder of the repo: its extra file is '/<repo path>' (ttsOverrides companions)."""
    got = []
    monkeypatch.setattr(tts_bench, 'fetch', lambda repo, path, rev: got.append((repo, path, rev)) or path)
    card = {'rungs': [{'quant': 'q8_0', 'artifact': 'audio-cpp/audio.cpp-gguf/MioTTS-1.7B-GGUF/miotts-1.7b-q8_0.gguf',
                       'revision': 'abc', 'extraFiles': []}],
            'extraFiles': [['/MioCodec-25Hz-44.1kHz-v2-GGUF/miocodec-25hz-44khz-v2-q8_0.gguf', 1]]}
    tts_bench.rung_files(card, 'q8_0')
    assert got == [('audio-cpp/audio.cpp-gguf', 'MioTTS-1.7B-GGUF/miotts-1.7b-q8_0.gguf', 'abc'),
                   ('audio-cpp/audio.cpp-gguf', 'MioCodec-25Hz-44.1kHz-v2-GGUF/miocodec-25hz-44khz-v2-q8_0.gguf', 'abc')]


def test_a_cell_over_its_time_limit_is_stopped_and_recorded_missing(monkeypatch):
    """Owner, 2026-11-29: a cell must never keep the CPU busy all night. Each cell has a wall-clock limit."""
    monkeypatch.setenv('SK_BENCH_CELL_MINUTES', '0.02')
    monkeypatch.setattr(tts_bench, '__file__', str(HERE / 'sleepy_cell.py'))
    (HERE / 'sleepy_cell.py').write_text('import time\ntime.sleep(30)\n')
    try:
        got = tts_bench.run_cell({'kind': 'accuracy'})
    finally:
        (HERE / 'sleepy_cell.py').unlink()
    assert got == {'missing': 'timed out after 0.02 min'}


def test_every_cell_fixes_the_seed_it_was_measured_with(monkeypatch):
    """Owner, 2026-12-01: a synthesis draws a random seed unless the process fixes one (SOKUJI_TTS_SEED). Every cell runs
    a model, so every cell fixes the seed the measurements were taken with: 0, or 1 for the S3Gen families, which read 0
    as "pick a random one" (the library sent exactly these before the seed was random)."""
    seen = []

    class Done:
        returncode, stdout, stderr = 0, 'CELL {"error": 1.0}\n', ''

    monkeypatch.setattr(tts_bench.subprocess, 'run', lambda *a, **kw: seen.append(kw['env']) or Done())
    monkeypatch.delenv('SOKUJI_TTS_SEED', raising=False)
    for family in ('qwen3_tts', 'supertonic', 'chatterbox', 'kitten_tts2', 'chatterbox_turbo', 'sopro_tts'):
        for kind in ('accuracy', 'speed', 'latency', 'cancel'):
            tts_bench.run_cell({'kind': kind, 'card': {'family': family}})
    want = [('1' if f in ('chatterbox', 'kitten_tts2', 'chatterbox_turbo') else '0')
            for f in ('qwen3_tts', 'supertonic', 'chatterbox', 'kitten_tts2', 'chatterbox_turbo', 'sopro_tts') for _ in range(4)]
    assert [env.get('SOKUJI_TTS_SEED') for env in seen] == want
    assert 'SOKUJI_TTS_SEED' not in tts_bench.os.environ   # the harness's own process is left as it was
    assert all(env.get('PATH') == tts_bench.os.environ.get('PATH') for env in seen)   # the rest of the environment passes on


def test_cpu_cells_use_a_capped_thread_count(monkeypatch):
    monkeypatch.delenv('SK_BENCH_THREADS', raising=False)
    assert tts_bench.cell_threads('cpu', 'accuracy') == 8
    assert tts_bench.cell_threads('vulkan', 'accuracy') == 0          # the library's own choice on a GPU
    # A speed cell times what the app does: the library's own thread count, whatever the cap.
    assert tts_bench.cell_threads('cpu', 'speed') == 0
    monkeypatch.setenv('SK_BENCH_THREADS', '4')
    assert tts_bench.cell_threads('cpu', 'accuracy') == 4
    assert tts_bench.cell_threads('cpu', 'speed') == 0


def test_a_repo_path_with_spaces_is_quoted_in_the_url():
    """GLM-TTS lives in 'Text to audio (TTS)/' of a mirror repo."""
    assert tts_bench.resolve_url('mirek190/audio.cpp', 'Text to audio (TTS)/GLM-TTS_Q8.gguf', 'abc') == \
        'https://huggingface.co/mirek190/audio.cpp/resolve/abc/Text%20to%20audio%20%28TTS%29/GLM-TTS_Q8.gguf'
    assert tts_bench.resolve_url('a/b', 'x.gguf', None) == 'https://huggingface.co/a/b/resolve/main/x.gguf'


# ------------------------------------------------------------------------------------- latency and streaming accuracy

TRACE = [(100, 80), (150, 160), (400, 320)]   # (arrival ms from the synth start, chunk ms)


def test_stall_free_start_is_the_latest_start_that_never_runs_dry():
    """Playback started at s plays chunk i at s + Σ_{j<i} d_j: it must have arrived by then."""
    assert tts_bench.stall_free_start_ms(TRACE) == 160
    assert tts_bench.stall_free_start_ms([(250, 900)]) == 250   # one chunk: as soon as it is there


def test_playing_at_once_stalls_where_a_chunk_comes_late():
    """The app's ClipQueue: a chunk continues at the tail while more than two render quanta are left, else it starts one
    lead (50 ms) after it arrives. 100 → plays 150-230; 150 → 230-390; 400 comes after the tail ran dry → 450: 60 ms."""
    assert tts_bench.stall_ms_if_immediate(TRACE) == 60
    assert tts_bench.stall_ms_if_immediate([(300, 100), (350, 200)]) == 0     # arrived while the first still played
    # Under two render quanta (10.7 ms) of tail left: a fresh start, so a gap even before the tail ran out.
    assert round(tts_bench.stall_ms_if_immediate([(0, 55), (100, 10)]), 3) == 45.0


def _stream_and_offline():
    stream = {'lang': 'en', 'rtf_load': 0.5, 'sentences': [
        {'text': 'a', 'wall_ms': 1000, 'chunks': [[100, 80], [150, 160], [400, 320]]},
        {'text': 'b', 'wall_ms': 2000, 'chunks': [[200, 500]]},
        {'text': 'c', 'wall_ms': 3000, 'chunks': [[300, 100], [350, 200]]},
    ]}
    offline = {'lang': 'en', 'sentences': [{'wall_ms': 800, 'audio_s': 0.56}, {'wall_ms': 1000, 'audio_s': 0.5},
                                            {'wall_ms': 2000, 'audio_s': 0.3}]}
    return stream, offline


def test_latency_summary_takes_medians_and_the_slowdown():
    stream, offline = _stream_and_offline()
    assert tts_bench.latency_summary(stream, offline) == {
        'lang': 'en', 'k': 3, 'rtf_load': 0.5,
        'ttfa_ms': 200, 'wall_ms': 2000, 'offline_wall_ms': 1000, 'audio_s': 0.5, 'n_chunks': 2,
        'stall_free_start_ms': 200, 'stall_ms_if_immediate': 0,
        'chunk_ms': {'min': 80, 'median': 180, 'max': 500},
        'slowdown': 1.5,                                         # median of 1.25, 2.0, 1.5
    }
    # A dead cell is missing, never a figure, and the report flags it.
    assert 'missing' in tts_bench.latency_summary({'missing': 'process died (signal 9)'}, offline)
    assert 'missing' in tts_bench.latency_summary(stream, {'missing': 'timed out after 30 min'})
    # Recorded: the summary into results, the trace (with the offline wall per sentence) into the traces file.
    entry, traces = {'languages': ['en'], 'accuracy': {}, 'performance': {}}, {}
    card = {'id': 'demo', 'family': 'qwen3_tts'}
    tts_bench.record_latency(entry, traces, 'demo@q8_0', 'cpu', card, stream, offline)
    assert entry['latency']['cpu']['slowdown'] == 1.5
    assert traces['demo@q8_0/cpu'] == {'family': 'qwen3_tts', 'lang': 'en', 'rtf_load': 0.5, 'sentences': [
        {'text': 'a', 'wall_ms': 1000, 'offline_wall_ms': 800, 'chunks': [[100, 80], [150, 160], [400, 320]]},
        {'text': 'b', 'wall_ms': 2000, 'offline_wall_ms': 1000, 'chunks': [[200, 500]]},
        {'text': 'c', 'wall_ms': 3000, 'offline_wall_ms': 2000, 'chunks': [[300, 100], [350, 200]]}]}
    # A re-run that dies replaces the earlier figure and drops its trace (no stale trace beside a missing cell).
    tts_bench.record_latency(entry, traces, 'demo@q8_0', 'cpu', card, {'missing': 'exit 1: boom'}, offline)
    assert 'missing' in entry['latency']['cpu'] and 'demo@q8_0/cpu' not in traces
    assert any('demo@q8_0' in line and 'cpu' in line and 'FLAG' in line
               for line in tts_bench.streaming_report({'demo@q8_0': entry}))


def test_latency_speaks_english_or_the_first_language(tmp_path, monkeypatch):
    assert tts_bench.timing_lang({'languages': ['zh', 'en', 'ja']}) == 'en'
    assert tts_bench.timing_lang({'languages': ['ja']}) == 'ja'
    assert tts_bench.timing_lang({'languages': ['de', 'fr']}) == 'de'
    assert tts_bench.timing_lang({'languages': ['multi']}) == 'en'
    tsv = tmp_path / 'test.tsv'
    write_tsv(tsv, [(i, 'y' * (40 + 10 * i)) for i in range(15)])          # 40 … 180 characters
    monkeypatch.setattr(fleurs, 'tsv_for', lambda lang: tsv)
    texts = tts_bench.latency_texts('en', 20)
    assert texts and all(60 <= len(t) <= 150 for t in texts) and len(texts) == 10


def test_latency_runs_streaming_cards_and_skips_the_cpu_for_cards_without_a_cpu_tier():
    """`--cards streaming` is every card that streams in the app (dump-cards.ts says which, and which have a CPU tier):
    not the owner's whole-sentence cards (card 7e164bd7: vibevoice-7b, kokoro-82m, ...). A card with no CPU deployment
    (vibevoice-7b) is not timed on the CPU."""
    allc = tts_bench.cards()
    assert all('streaming' in c and 'cpuTier' in c for c in allc)
    streaming = tts_bench.choose_cards(allc, 'streaming')
    ids = {c['id'] for c in streaming}
    assert 'qwen3-tts-0.6b' in ids and 'vibevoice-1.5b' in ids and 'omnivoice-0.6b' not in ids
    assert 'vibevoice-7b' not in ids and 'kokoro-82m' not in ids
    # Named ids run as named (a card that cannot stream records a missing cell), in catalog order.
    assert [c['id'] for c in tts_bench.choose_cards(allc, 'kokoro-82m,omnivoice-0.6b')] == ['omnivoice-0.6b', 'kokoro-82m']
    named = tts_bench.choose_cards(allc, 'vibevoice-7b,vibevoice-1.5b')
    assert [c['id'] for c in tts_bench.latency_cards(named, 'cpu')] == ['vibevoice-1.5b']
    assert {c['id'] for c in tts_bench.latency_cards(named, 'vulkan')} == {'vibevoice-1.5b', 'vibevoice-7b'}


class FakeClock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


class FakeSpeech:
    """A speech handle that streams 100 ms, an empty chunk, then 200 ms of stereo, 100 ms apart; offline it returns
    the same audio at the end. Every call takes 500 ms of the fake clock."""
    def __init__(self, clock):
        self.clock, self.calls = clock, []

    def synth(self, text, language=None, speed=1.0, on_chunk=None):
        import numpy as np
        self.calls.append((text, language, on_chunk is not None))
        parts = [np.zeros(2400, dtype=np.float32), np.zeros(0, dtype=np.float32), np.zeros((4800, 2), dtype=np.float32)]
        for p in parts:
            self.clock.t += 0.1
            if on_chunk is not None:
                on_chunk(p, 24000)
        self.clock.t += 0.2
        return np.zeros(7200, dtype=np.float32), 24000


def test_a_streamed_synth_records_when_each_chunk_arrived():
    clock = FakeClock()
    model = FakeSpeech(clock)
    got = tts_bench.latency_run(model, 'en', ['One sentence.'], streaming=True, clock=clock)
    # Warmed, then the app's own rtf sentence (measureRtfTts: wall ÷ audio of one synth), then the texts, streamed.
    assert model.calls[0] == ('Hello.', 'en', False)
    assert model.calls[1] == (tts_bench.BENCH_TTS_TEXT, 'en', False)
    assert model.calls[2] == ('One sentence.', 'en', True)
    assert got['rtf_load'] == round(0.5 / 0.3, 3) and got['lang'] == 'en'
    # From the synth start; the empty chunk is not a chunk; a stereo chunk's length is its frames.
    assert got['sentences'] == [{'text': 'One sentence.', 'wall_ms': 500.0, 'chunks': [[100.0, 100.0], [300.0, 200.0]]}]
    bench_ts = (REPO / 'electron' / 'engine' / 'accel' / 'bench.ts').read_text()
    assert f"export const BENCH_TTS_TEXT = '{tts_bench.BENCH_TTS_TEXT}';" in bench_ts   # the app's sentence, mirrored
    clock = FakeClock()
    model = FakeSpeech(clock)
    offline = tts_bench.latency_run(model, 'en', ['One sentence.'], streaming=False, clock=clock)
    assert [c[0] for c in model.calls] == ['Hello.', 'One sentence.'] and not any(c[2] for c in model.calls)
    assert offline == {'lang': 'en', 'sentences': [{'wall_ms': 500.0, 'audio_s': 0.3}]}


def test_sample_sentences_can_skip_short_ones(tmp_path):
    tsv = tmp_path / 'test.tsv'
    lengths = [10, 59, 60, 100, 150, 151, 199, 300]
    write_tsv(tsv, [(i, chr(ord('a') + i) * n) for i, n in enumerate(lengths)])
    got = fleurs.sample_sentences('en', 20, tsv_path=tsv, min_chars=60, max_chars=150)
    assert sorted(len(t) for t in got) == [60, 100, 150]
    # The default keeps the shipped sample: nothing skipped below, 200 above.
    assert sorted(len(t) for t in fleurs.sample_sentences('en', 20, tsv_path=tsv)) == [10, 59, 60, 100, 150, 151, 199]
    assert fleurs.sample_sentences('en', 3, tsv_path=tsv) == fleurs.sample_sentences('en', 3, tsv_path=tsv, min_chars=0)


def test_streaming_accuracy_uses_graded_sentences_and_its_own_slot(tmp_path, monkeypatch):
    tsv = tmp_path / 'test.tsv'
    write_tsv(tsv, [(i, f'Sentence number {i} is here.') for i in range(200)])
    monkeypatch.setattr(fleurs, 'tsv_for', lambda lang: tsv)
    graded = fleurs.sample_sentences('en', 20)
    # Streaming scores the first n of the 20 the offline grade was taken on: a subset, so the two compare.
    assert tts_bench.accuracy_texts('en', 5, 'streaming') == graded[:5]
    assert tts_bench.accuracy_texts('en', 20, 'offline') == graded
    # Its languages: the asked ones the card speaks, else its first.
    assert tts_bench.streaming_langs({'languages': ['zh', 'en', 'ja', 'ko']}, ['en', 'zh', 'ja']) == ['en', 'zh', 'ja']
    assert tts_bench.streaming_langs({'languages': ['ja']}, ['en', 'zh', 'ja']) == ['ja']
    assert tts_bench.streaming_langs({'languages': ['de']}, ['en', 'zh', 'ja']) == ['de']
    assert tts_bench.streaming_langs({'languages': ['multi']}, ['en', 'zh', 'ja']) == ['en', 'zh', 'ja']
    assert tts_bench.streaming_langs({'languages': ['de', 'fr']}, []) == ['de', 'fr']
    # Its own slot, stamped with its mode, and its trace (with chars and audio_s) in the traces file.
    results, traces = {'k@q8_0': {'languages': ['en'], 'accuracy': {'en': {'error': 3.0}}, 'performance': {}}}, {}
    trace = {'family': 'f', 'lang': 'en', 'rtf_load': 0.4,
             'sentences': [{'text': 'Hi there.', 'wall_ms': 900.0, 'chunks': [[300.0, 500.0]], 'chars': 9, 'audio_s': 0.5}]}
    args = {'card': {'id': 'k'}, 'quant': 'q8_0', 'lang': 'en', 'mode': 'streaming'}
    tts_bench.record_accuracy(results, traces, args, {'error': 4.0, 'nRequested': 5, 'trace': trace})
    assert results['k@q8_0']['accuracy'] == {'en': {'error': 3.0}}                       # the offline grade untouched
    assert results['k@q8_0']['accuracy_streaming']['en'] == {'error': 4.0, 'nRequested': 5, 'mode': 'streaming'}
    assert traces['k@q8_0/accuracy-en'] == trace
    tts_bench.record_accuracy(results, traces, {**args, 'mode': 'offline'}, {'error': 2.5, 'nRequested': 20})
    assert results['k@q8_0']['accuracy']['en'] == {'error': 2.5, 'nRequested': 20, 'mode': 'offline'}
    # Resuming matches the mode: an absent mode is offline.
    done = {'error': 1.0, 'nRequested': 5, 'device': 'vulkan', 'recognizer': 'handy'}
    entry = {'accuracy': {'en': done}, 'accuracy_streaming': {'en': {**done, 'mode': 'streaming'}, 'zh': done}}
    assert tts_bench.pending_langs(entry, ['en', 'zh', 'ja'], 5, 'vulkan', 'handy', 'streaming') == ['zh', 'ja']
    assert tts_bench.pending_langs(entry, ['en'], 5, 'vulkan', 'handy') == []
    assert tts_bench.pending_langs({'accuracy': {'en': {**done, 'mode': 'streaming'}}}, ['en'], 5, 'vulkan', 'handy') == ['en']


def test_the_streaming_verdict_uses_the_offline_interval(tmp_path, monkeypatch):
    with_upper = {'error': 4.0, 'ciLower': 2.0, 'ciUpper': 7.0}
    assert tts_bench.streaming_verdict(with_upper, {'error': 6.5}) == {'worse': False, 'upper': 7.0, 'upper_source': 'ciUpper'}
    assert tts_bench.streaming_verdict(with_upper, {'error': 7.5})['worse'] is True
    # A grade from before cells kept their upper bound: the lower one mirrored about the error.
    old = {'error': 4.0, 'ciLower': 2.0}
    assert tts_bench.streaming_verdict(old, {'error': 6.0}) == {'worse': False, 'upper': 6.0, 'upper_source': 'mirrored'}
    assert tts_bench.streaming_verdict(old, {'error': 6.5})['worse'] is True
    # report-streaming flags a worse language, and one whose streaming cell died.
    results = {'k@q8_0': {'languages': ['en', 'zh', 'ja'], 'accuracy': {'en': old, 'zh': old, 'ja': old}, 'performance': {},
                          'accuracy_streaming': {'en': {'error': 9.0, 'mode': 'streaming'}, 'zh': {'error': 4.5, 'mode': 'streaming'},
                                                 'ja': {'missing': 'exit 1: boom'}}}}
    lines = tts_bench.streaming_report(results)
    flagged = {lang for lang in ('en', 'zh', 'ja') for line in lines if f' {lang} ' in line and 'FLAG' in line}
    assert flagged == {'en', 'ja'}
    # Each line names both sample sizes, so a 5-sentence streaming score read against a 20-sentence offline interval
    # says so (the verdict itself is the design's: the streaming error against the offline interval).
    sized = {'k@q8_0': {'languages': ['en'], 'accuracy': {'en': {**old, 'n': 20}}, 'performance': {},
                        'accuracy_streaming': {'en': {'error': 4.5, 'mode': 'streaming', 'n': 5}}}}
    [line] = tts_bench.streaming_report(sized)
    assert 'streaming 4.5 (n 5) against offline 4.0 (n 20)' in line and line.endswith('ok')
    [line] = tts_bench.streaming_report({'k@q8_0': {**sized['k@q8_0'], 'accuracy': {'en': old}}})
    assert 'streaming 4.5 (n 5) against offline 4.0 (n ?)' in line   # a grade with no n says it has none
    # New cells carry the upper bound (score() returns ciUpper).
    import types
    fake = types.ModuleType('score')
    fake.bootstrap_error_rate_ci = lambda rs, hs, fn: (0.1, 0.3)
    fake.resolve_metric = lambda lang, metric: 'wer'
    fake.resolve_normalizer = lambda lang: (lambda s: s.lower())
    monkeypatch.setitem(sys.modules, 'score', fake)
    (tmp_path / 'native/build/x/_deps/transcribe-src/scripts/wer').mkdir(parents=True)
    monkeypatch.setattr(tts_bench, 'REPO', tmp_path)
    got = tts_bench.score('en', ['a b c d'], ['a b c x'])
    assert got['error'] == 25.0 and abs(got['ciLower'] - 10.0) < 1e-9 and abs(got['ciUpper'] - 30.0) < 1e-9


def _render(tmp_path, monkeypatch, results):
    monkeypatch.setattr(tts_bench, 'RESULTS', tmp_path / 'results.json')
    monkeypatch.setattr(tts_bench, 'RENDERED', tmp_path / 'rendered.json')
    tts_bench.save_and_render(results)
    return (tmp_path / 'rendered.json').read_text()


def test_measurements_never_reach_the_rendered_catalog(tmp_path, monkeypatch):
    """Latency, cancel and streaming accuracy are evidence for the release report: the grades the app shows stay the
    offline ones, whatever those sections hold."""
    base = {'_machine': 'm', 'k@q8_0': {'languages': ['en'], 'accuracy': {'en': {'error': 3.0, 'ciLower': 2.0}},
                                         'performance': {'cpu': 1.0}}}
    plain = _render(tmp_path, monkeypatch, json.loads(json.dumps(base)))
    measured = json.loads(json.dumps(base))
    measured['k@q8_0'].update({
        'latency': {'cpu': {'ttfa_ms': 300.0, 'slowdown': 1.1}, 'accelerated': {'missing': 'x'}},
        'cancel': {'cpu': {'same': True}},
        'accuracy_streaming': {'en': {'error': 50.0, 'ciLower': 40.0, 'mode': 'streaming'}, 'zh': {'error': 1.0}},
    })
    assert _render(tmp_path, monkeypatch, measured) == plain


def test_a_side_run_merges_its_new_sections_only(tmp_path, monkeypatch):
    """BigBlack measures latency into a side file; `merge --from` brings its latency, cancel and streaming-accuracy
    sections and their traces into the main files, and nothing else (the grades stay the main file's; speeds come
    only from a side run on the same machine, tier by tier)."""
    assert tts_bench.TRACES == HERE / 'latency-traces.json'
    assert tts_bench.traces_for(tmp_path / 'side.json') == tmp_path / 'side.latency-traces.json'
    main = {'_machine': 'reference', 'a@q8_0': {
        'languages': ['en'], 'accuracy': {'en': {'error': 1.0}}, 'performance': {'cpu': 1.0},
        'latency': {'cpu': {'slowdown': 1.0}}, 'accuracy_streaming': {'en': {'error': 1.5, 'mode': 'streaming'}}}}
    main_traces = {'a@q8_0/cpu': {'family': 'f', 'sentences': [{'text': 'old'}]},
                   'a@q8_0/accuracy-en': {'family': 'f', 'sentences': [{'text': 'old'}]}}
    side = {'_machine': 'reference', 'a@q8_0': {
        'languages': ['en'], 'accuracy': {'en': {'error': 9.0}}, 'performance': {'cpu': 9.0, 'accelerated': 9.0},
        'latency': {'accelerated': {'slowdown': 1.2}}, 'cancel': {'cpu': {'same': True}},
        'accuracy_streaming': {'en': {'missing': 'exit 1: boom'}}},
        'b@f16': {'languages': ['ja'], 'accuracy': {}, 'performance': {}, 'latency': {'cpu': {'slowdown': 1.3}}}}
    side_traces = {'a@q8_0/accelerated': {'family': 'f', 'sentences': [{'text': 'new', 'chunks': [[1.0, 2.0]]}]},
                   'b@f16/cpu': {'family': 'g', 'sentences': []}}
    monkeypatch.setattr(tts_bench, 'RESULTS', tmp_path / 'results.json')
    monkeypatch.setattr(tts_bench, 'RENDERED', tmp_path / 'rendered.json')
    monkeypatch.setattr(tts_bench, 'TRACES', tmp_path / 'latency-traces.json')
    (tmp_path / 'results.json').write_text(json.dumps(main))
    tts_bench.save_traces(main_traces)
    (tmp_path / 'side').mkdir()
    (tmp_path / 'side' / 'results.json').write_text(json.dumps(side))
    tts_bench.traces_for(tmp_path / 'side' / 'results.json').write_text(json.dumps(side_traces))
    tts_bench.merge(tmp_path / 'side' / 'results.json')
    got, traces = tts_bench.load_results(), tts_bench.load_traces()
    a = got['a@q8_0']
    assert got['_machine'] == 'reference'
    assert a['accuracy'] == {'en': {'error': 1.0}} and a['performance'] == {'cpu': 9.0, 'accelerated': 9.0}
    assert a['latency'] == {'cpu': {'slowdown': 1.0}, 'accelerated': {'slowdown': 1.2}}
    assert a['cancel'] == {'cpu': {'same': True}}
    assert a['accuracy_streaming'] == {'en': {'missing': 'exit 1: boom'}}
    assert got['b@f16'] == {'languages': ['ja'], 'accuracy': {}, 'performance': {}, 'latency': {'cpu': {'slowdown': 1.3}}}
    assert traces == {'a@q8_0/cpu': main_traces['a@q8_0/cpu'],                       # untouched tier kept
                      'a@q8_0/accelerated': side_traces['a@q8_0/accelerated'],
                      'b@f16/cpu': side_traces['b@f16/cpu']}                          # the died cell's old trace dropped


def test_a_card_the_catalog_no_longer_has_is_neither_rendered_nor_merged_back(tmp_path, monkeypatch):
    """Task 13 dropped OuteTTS; a side file written before that still held its speeds, and the next merge put them back
    into the shipped data. Results for a card `cards()` does not list are not written, not rendered, not merged."""
    monkeypatch.setattr(tts_bench, 'catalog_ids', lambda: {'x', 'y'})
    cell = {'languages': ['en'], 'accuracy': {}, 'performance': {'cpu': 1.0}}
    main = {'_machine': 'M', 'x@q8_0': cell}
    side = {'_machine': 'M', 'x@q8_0': cell, 'dropped@q8_0': {'languages': ['en'], 'accuracy': {}, 'performance': {'cpu': 0.12}}}
    path = _side_merge_setup(tmp_path, monkeypatch, main, side)
    tts_bench.merge(path)
    assert list(tts_bench.load_results()) == ['_machine', 'x@q8_0']
    assert 'dropped' not in (tmp_path / 'rendered.json').read_text() and 'dropped' not in (tmp_path / 'results.json').read_text()
    # The format the file already uses.
    assert (tmp_path / 'results.json').read_text() == json.dumps(tts_bench.load_results(), ensure_ascii=False, indent=1, sort_keys=True) + '\n'


def _side_merge_setup(tmp_path, monkeypatch, main, side):
    monkeypatch.setattr(tts_bench, 'RESULTS', tmp_path / 'results.json')
    monkeypatch.setattr(tts_bench, 'RENDERED', tmp_path / 'rendered.json')
    monkeypatch.setattr(tts_bench, 'TRACES', tmp_path / 'latency-traces.json')
    (tmp_path / 'results.json').write_text(json.dumps(main))
    (tmp_path / 'side.json').write_text(json.dumps(side))
    return tmp_path / 'side.json'


def test_a_side_run_on_the_same_machine_brings_its_speeds_tier_by_tier(tmp_path, monkeypatch):
    main = {'_machine': 'M', 'x@q8_0': {'languages': ['en'], 'accuracy': {'en': {'error': 1.0}}, 'performance': {'cpu': 1.0, 'accelerated': 1.0}},
            'y@q8_0': {'languages': ['en'], 'accuracy': {}, 'performance': {'cpu': 2.0}}}
    side = {'_machine': 'M', 'x@q8_0': {'languages': ['en'], 'accuracy': {}, 'performance': {'accelerated': 3.2}}}
    path = _side_merge_setup(tmp_path, monkeypatch, main, side)
    tts_bench.merge(path)
    got = tts_bench.load_results()
    assert got['x@q8_0']['performance'] == {'cpu': 1.0, 'accelerated': 3.2}   # the side wins its tier, the main keeps the other
    assert got['x@q8_0']['accuracy'] == {'en': {'error': 1.0}}
    assert got['y@q8_0'] == main['y@q8_0'] and got['_machine'] == 'M'


def test_a_main_without_a_machine_takes_a_side_runs_speeds(tmp_path, monkeypatch):
    side = {'_machine': 'M', 'x@q8_0': {'languages': ['en'], 'accuracy': {}, 'performance': {'cpu': 3.2}}}
    path = _side_merge_setup(tmp_path, monkeypatch, {}, side)
    tts_bench.merge(path)
    assert tts_bench.load_results()['x@q8_0']['performance'] == {'cpu': 3.2}
    assert tts_bench.load_results()['_machine'] == 'M'   # the speeds say whose they are


def test_a_side_run_from_another_machine_fails_the_merge_and_writes_nothing(tmp_path, monkeypatch):
    main = {'_machine': 'M1', 'x@q8_0': {'languages': ['en'], 'accuracy': {}, 'performance': {'cpu': 1.0}}}
    side = {'_machine': 'M2', 'x@q8_0': {'languages': ['en'], 'accuracy': {}, 'performance': {'cpu': 9.0},
                                         'latency': {'cpu': {'slowdown': 1.0}}}}
    path = _side_merge_setup(tmp_path, monkeypatch, main, side)
    tts_bench.traces_for(path).write_text(json.dumps({'x@q8_0/cpu': {'family': 'f', 'sentences': []}}))
    before = (tmp_path / 'results.json').read_text()
    with pytest.raises(RuntimeError, match=r'M1.*M2|M2.*M1'):
        tts_bench.merge(path)
    assert (tmp_path / 'results.json').read_text() == before
    assert not (tmp_path / 'latency-traces.json').exists() and not (tmp_path / 'rendered.json').exists()


def test_merge_refuses_its_own_results_file(tmp_path, monkeypatch):
    main = {'_machine': 'M', 'x@q8_0': {'languages': ['en'], 'accuracy': {}, 'performance': {'cpu': 1.0}}}
    _side_merge_setup(tmp_path, monkeypatch, main, main)
    before = (tmp_path / 'results.json').read_text()
    with pytest.raises(RuntimeError, match='own results'):
        tts_bench.merge(tmp_path / 'sub' / '..' / 'results.json')
    assert (tmp_path / 'results.json').read_text() == before


def test_a_speed_run_on_an_empty_results_file_times_each_default_quant():
    cards = [{'id': 'a', 'defaultQuant': 'bf16', 'rungs': [{'quant': 'bf16'}, {'quant': 'q8_0'}]},
             {'id': 'b', 'defaultQuant': 'q4_k', 'rungs': [{'quant': 'q4_k'}]}]
    assert [tts_bench.speed_quants(c, {}) for c in cards] == [['bf16'], ['q4_k']]


def test_filipino_reaches_soniox_as_tagalog():
    import numpy as np
    assert tts_bench.choose_recognizer('soniox', 'fil', {}) == 'soniox'
    api = FakeSoniox()
    tts_bench.soniox_run(np.zeros(1600, dtype=np.float32), 'fil', api, sleep=lambda s: None)
    create = next(j for m, p, j in api.calls if (m, p) == ('POST', '/v1/transcriptions'))
    assert create['language_hints'] == ['tl']
    assert tts_bench.SONIOX_CODE == {'fil': 'tl'}


def test_a_speed_cell_times_the_offline_synthesis(tmp_path, monkeypatch):
    """The shipped speed figures were measured offline: a speed cell loads with mode=TTS_MODE_OFFLINE, so a rerun keeps
    their meaning now that the family default streams. Latency names its way (offline or streaming)."""
    import types
    import numpy as np
    loads = []

    class Model:
        def presets(self):
            return []

        def synth(self, text, language=None, speed=1.0, on_chunk=None):
            pcm = np.zeros(24000, dtype=np.float32)
            if on_chunk is not None:
                on_chunk(pcm, 24000)
            return pcm, 24000

        def unload(self):
            pass

    fake = types.ModuleType('sokuji_native')
    fake.TTS_MODE_DEFAULT, fake.TTS_MODE_OFFLINE, fake.TTS_MODE_STREAMING = 0, 1, 2
    fake.init = lambda n_threads=0: None
    fake.devices = lambda: [types.SimpleNamespace(kind='cpu')]
    fake.tts_load = lambda path, family, device=None, language=None, mode=0: loads.append(mode) or Model()
    monkeypatch.setitem(sys.modules, 'sokuji_native', fake)
    monkeypatch.setattr(tts_bench, 'SEAMS', tmp_path / 'seams')
    monkeypatch.setattr(tts_bench, 'rung_files', lambda card, quant: tmp_path / 'model.gguf')
    tsv = tmp_path / 'test.tsv'
    write_tsv(tsv, [(i, f'Sentence number {i} is long enough to be a latency sentence, at least sixty characters.') for i in range(10)])
    monkeypatch.setattr(fleurs, 'tsv_for', lambda lang: tsv)
    card = {'id': 'demo', 'family': 'qwen3_tts', 'voiceRequired': False, 'loadLanguage': ''}
    base = {'card': card, 'quant': 'q8_0', 'lang': 'en', 'device': 'cpu'}
    assert 'performance' in tts_bench.cell({**base, 'kind': 'speed'})
    assert loads == [fake.TTS_MODE_OFFLINE]
    tts_bench.cell({**base, 'kind': 'latency', 'mode': 'streaming', 'k': 2})
    tts_bench.cell({**base, 'kind': 'latency', 'mode': 'offline', 'k': 2})
    assert loads[1:] == [fake.TTS_MODE_STREAMING, fake.TTS_MODE_OFFLINE]
    # Only the streamed cell leaves a capture: its first sentence, at the rate the chunks came at.
    assert sorted(p.name for p in (tmp_path / 'seams').iterdir()) == ['demo@q8_0.cpu.f32', 'demo@q8_0.cpu.json']
    assert json.loads((tmp_path / 'seams' / 'demo@q8_0.cpu.json').read_text()) == {'rate': 24000, 'channels': 1, 'frames': [24000]}


# ------------------------------------------------------------------------------------------ cancel and seam captures

def test_cancel_verdict_requires_the_same_audio():
    import numpy as np
    a = np.array([0.0, 0.5, -0.25], dtype=np.float32)
    assert tts_bench.cancel_verdict(a, a.copy()) == {'same': True, 'max_diff': 0.0, 'samples': [3, 3]}
    off = a.copy()
    off[1] += 0.125
    assert tts_bench.cancel_verdict(a, off) == {'same': False, 'max_diff': 0.125, 'samples': [3, 3]}
    longer = np.append(a, np.float32(1.0))   # a different length is never the same, whatever the overlap holds
    got = tts_bench.cancel_verdict(a, longer)
    assert got == {'same': False, 'max_diff': 0.0, 'samples': [3, 4]}


def test_a_long_text_is_long_enough_for_two_text_chunks(monkeypatch):
    sentences = [f'Sentence {i} ' + 'x' * 100 + '.' for i in range(10)]
    asked = []

    def sample(lang, n=20, **kw):
        asked.append((lang, kw))
        return sentences
    monkeypatch.setattr(tts_bench.fleurs, 'sample_sentences', sample)
    text = tts_bench.long_text('en')
    assert len(text) >= 330 and asked[0][0] == 'en'
    assert text == ' '.join(sentences[:len(text.split('Sentence')) - 1])   # whole sentences, one space, in order
    assert len(text) - len(sentences[len(text.split('Sentence')) - 2]) < 330   # and no sentence more than needed
    monkeypatch.setattr(tts_bench.fleurs, 'sample_sentences', lambda lang, n=20, **kw: sentences[:2])
    import pytest
    with pytest.raises(RuntimeError):
        tts_bench.long_text('en')


class CancelSpeech:
    """Streams three 100 ms chunks at 100 ms apart; a False from on_chunk raises status -5 as the binding does.
    drift: added to every run after a cancel (a cancel that leaves state behind); wander: added once more on every
    call (a model that does not repeat itself); first: added to the first call only (MOSS-TTS-Nano's first run)."""
    def __init__(self, clock, honours=True, drift=0.0, wander=0.0, first=0.0):
        self.clock, self.honours, self.drift, self.cancelled = clock, honours, drift, 0
        self.wander, self.first, self.calls = wander, first, []

    def synth(self, text, language=None, speed=1.0, on_chunk=None):
        import numpy as np
        self.calls.append('stream' if on_chunk is not None else 'offline')
        level = (0.25 + (self.drift if self.cancelled else 0.0) + self.wander * len(self.calls)
                 + (self.first if len(self.calls) == 1 else 0.0))
        out = []
        for i in range(3):
            self.clock.t += 0.1
            chunk = np.full(2400, level, dtype=np.float32)
            out.append(chunk)
            if on_chunk is not None and on_chunk(chunk.copy(), 24000) is False and self.honours:
                self.cancelled += 1
                self.clock.t += 0.05
                err = RuntimeError('cancelled (status -5)')
                err.status = -5
                raise err
        return np.concatenate(out), 24000


def test_cancel_then_resume_compares_the_run_after_with_a_repeat_run_before():
    """A discarded warm-up, two uncancelled runs (A1, A2), the cancelled synth, run B: `repeatable` is A1 against A2,
    `same` is B against A2, the steady state the cancel interrupted."""
    clock = FakeClock()
    model = CancelSpeech(clock)
    got = tts_bench.cancel_run(model, 'text', 'en', clock=clock)
    assert got == {'repeatable': True, 'same': True, 'max_diff': 0.0, 'samples': [7200, 7200],
                   'repeat_max_diff': 0.0, 'repeat_samples': [7200, 7200], 'cancel_ms': 50.0, 'chunks_before': 1}
    assert model.calls == ['offline', 'offline', 'offline', 'stream', 'offline']
    clock = FakeClock()
    got = tts_bench.cancel_run(CancelSpeech(clock, drift=0.5), 'text', 'en', clock=clock)
    assert got['repeatable'] is True and got['same'] is False and got['max_diff'] == 0.5 and got['cancel_ms'] == 50.0


def test_a_first_run_that_differs_from_later_ones_is_the_discarded_warm_up():
    clock = FakeClock()
    got = tts_bench.cancel_run(CancelSpeech(clock, first=0.5), 'text', 'en', clock=clock)
    assert got['repeatable'] is True and got['same'] is True and got['max_diff'] == 0.0


def test_a_card_that_does_not_repeat_itself_cannot_judge_the_cancel():
    """A1 differs from A2 with no cancel in between: equality after the cancel says nothing, so `same` is None (null),
    and both differences are kept."""
    clock = FakeClock()
    got = tts_bench.cancel_run(CancelSpeech(clock, wander=0.125), 'text', 'en', clock=clock)
    assert got['repeatable'] is False and got['same'] is None
    assert got['repeat_max_diff'] == 0.125 and got['max_diff'] == 0.25   # A2 is call 3, B call 5
    assert got['cancel_ms'] == 50.0 and got['chunks_before'] == 1


def test_a_cancel_that_does_not_stop_the_synth_is_missing_not_a_pass():
    clock = FakeClock()
    got = tts_bench.cancel_run(CancelSpeech(clock, honours=False), 'text', 'en', clock=clock)
    assert 'missing' in got and 'same' not in got


def test_report_streaming_shows_every_cancel_cell_and_flags_any_that_is_not_the_same():
    """A cancel cell is ok only when the run after the cancel is the same audio; one that differs, one the card cannot
    judge (it does not repeat itself: same is None), and a dead one end in FLAG. A cell from before `repeatable` was
    kept compared against the first run, and its same=True stands."""
    cells = {
        'same@q8_0': {'repeatable': True, 'same': True, 'max_diff': 0.0, 'cancel_ms': 0.1},
        'old@q8_0': {'same': True, 'max_diff': 0.0, 'cancel_ms': 1.5},
        'differs@q8_0': {'repeatable': True, 'same': False, 'max_diff': 2.09e-07, 'cancel_ms': 0.8},
        'wanders@q8_0': {'repeatable': False, 'same': None, 'max_diff': 0.25, 'repeat_max_diff': 0.125, 'cancel_ms': 50.0},
        'dead@q8_0': {'missing': 'a cancelled synth did not raise'},
    }
    lines = tts_bench.streaming_report({k: {'cancel': {'cpu': c}} for k, c in cells.items()})
    by_key = {line.split()[0]: line for line in lines}
    assert sorted(by_key) == sorted(cells) and all(' cpu ' in line and 'cancel' in line for line in lines)
    assert by_key['same@q8_0'].endswith('ok') and by_key['old@q8_0'].endswith('ok')
    for k in ('differs@q8_0', 'wanders@q8_0', 'dead@q8_0'):
        assert by_key[k].endswith('FLAG'), by_key[k]
    assert '2.09e-07' in by_key['differs@q8_0']
    assert 'not judged' in by_key['wanders@q8_0'] and 'ok' not in by_key['wanders@q8_0'].split()


def test_a_streaming_cell_keeps_its_first_sentence_chunks_for_the_seam_check(tmp_path):
    import numpy as np
    chunks = [np.arange(4, dtype=np.float32).reshape(2, 2), np.ones((3, 2), dtype=np.float32)]
    tts_bench.save_seam(tmp_path / 'seams', 'k@q8_0.cpu', chunks, 24000)
    meta = json.loads((tmp_path / 'seams' / 'k@q8_0.cpu.json').read_text())
    assert meta == {'rate': 24000, 'channels': 2, 'frames': [2, 3]}   # frames per chunk, interleaved
    raw = np.fromfile(tmp_path / 'seams' / 'k@q8_0.cpu.f32', dtype=np.float32)
    assert raw.shape == (10,)


def test_a_streamed_synth_hands_its_chunks_to_the_capture():
    import numpy as np
    clock = FakeClock()
    model = FakeSpeech(clock)
    kept = tts_bench.Capture()
    tts_bench.stream_trace(model, 'One.', 'en', clock=clock, capture=kept)
    assert [c.shape for c in kept] == [(2400,), (4800, 2)] and kept.rate == 24000   # the empty chunk is not kept


def test_a_cancel_cpu_cell_runs_on_the_capped_thread_count(monkeypatch):
    monkeypatch.delenv('SK_BENCH_THREADS', raising=False)
    assert tts_bench.cell_threads('cpu', 'cancel') == 8
    assert tts_bench.cell_threads('vulkan', 'cancel') == 0
    assert tts_bench.cell_threads('cpu', 'latency') == 0 and tts_bench.cell_threads('cpu', 'speed') == 0
    monkeypatch.setenv('SK_BENCH_THREADS', '4')
    assert tts_bench.cell_threads('cpu', 'cancel') == 4
    assert tts_bench.cell_threads('cpu', 'latency') == 0 and tts_bench.cell_threads('cpu', 'speed') == 0


def test_serbian_is_scored_in_one_script():
    """FLEURS sr_rs is Cyrillic and Soniox answers in Latin: both sides go to Latin before scoring."""
    ref = 'У архипелазима и језерима Вам није неопходна јахта.'
    hyp = 'U arhipelazima i jezerima vam nije neophodna jahta.'
    assert tts_bench.score('sr', [ref], [hyp])['error'] == 0
    assert tts_bench.score('sr', [ref], [hyp.replace('jahta', 'auto')])['error'] > 0


def test_a_language_without_a_fleurs_sample_is_missing_not_an_error():
    """eu and sq have a Soniox recognizer but no FLEURS sample: a clean missing, before any model loads."""
    for lang in ('eu', 'sq'):
        assert lang not in fleurs.FLEURS_CODE
        out = tts_bench.cell({'kind': 'accuracy', 'card': {}, 'quant': 'q', 'lang': lang, 'device': 'cpu', 'recognizer': 'soniox'})
        assert out == {'missing': f'no FLEURS sample for {lang}'}


SPEED_CELL = {'languages': ['en'], 'accuracy': {}, 'performance': {'cpu': 1.0}}


def test_speeds_for_a_removed_card_do_not_count_against_a_side_files_machine(tmp_path, monkeypatch):
    monkeypatch.setattr(tts_bench, 'catalog_ids', lambda: {'x'})
    main = {'_machine': 'M1', 'x@q8_0': SPEED_CELL}
    side = {'_machine': 'M2', 'x@q8_0': {'languages': ['en'], 'accuracy': {}, 'latency': {'cpu': {'ttfa': 1}}},
            'dropped@q8_0': {'languages': ['en'], 'accuracy': {}, 'performance': {'cpu': 9.0}}}
    tts_bench.merge(_side_merge_setup(tmp_path, monkeypatch, main, side))
    got = tts_bench.load_results()
    assert got['_machine'] == 'M1' and got['x@q8_0']['performance'] == {'cpu': 1.0} and 'dropped@q8_0' not in got


def test_a_side_run_with_speeds_and_no_machine_is_refused(tmp_path, monkeypatch):
    main = {'x@q8_0': {'languages': ['en'], 'accuracy': {}}}
    side = {'x@q8_0': SPEED_CELL}
    path = _side_merge_setup(tmp_path, monkeypatch, main, side)
    with pytest.raises(RuntimeError, match='machine'):
        tts_bench.merge(path)
    assert json.loads((tmp_path / 'results.json').read_text()) == main


def test_main_speeds_without_a_machine_refuse_a_labelled_side_run(tmp_path, monkeypatch):
    main = {'x@q8_0': SPEED_CELL}
    side = {'_machine': 'M', 'x@q8_0': {'languages': ['en'], 'accuracy': {}, 'performance': {'accelerated': 2.0}}}
    path = _side_merge_setup(tmp_path, monkeypatch, main, side)
    with pytest.raises(RuntimeError, match='machine'):
        tts_bench.merge(path)
    assert json.loads((tmp_path / 'results.json').read_text()) == main


def test_a_main_without_speeds_adopts_the_side_label_but_a_speedless_side_does_not_label(tmp_path, monkeypatch):
    main = {'x@q8_0': {'languages': ['en'], 'accuracy': {}}}
    side = {'_machine': 'M', 'x@q8_0': SPEED_CELL}
    tts_bench.merge(_side_merge_setup(tmp_path, monkeypatch, main, side))
    assert tts_bench.load_results()['_machine'] == 'M'
    side2 = {'_machine': 'Z', 'x@q8_0': {'languages': ['en'], 'accuracy': {}, 'latency': {'cpu': {'ttfa': 1}}}}
    (tmp_path / 'side.json').write_text(json.dumps(side2))
    (tmp_path / 'results.json').write_text(json.dumps({'x@q8_0': {'languages': ['en'], 'accuracy': {}}}))
    tts_bench.merge(tmp_path / 'side.json')
    assert '_machine' not in tts_bench.load_results()


def test_speeds_of_a_removed_main_card_do_not_block_a_side_run_from_another_machine(tmp_path, monkeypatch):
    monkeypatch.setattr(tts_bench, 'catalog_ids', lambda: {'x'})
    main = {'_machine': 'M1', 'dropped@q8_0': SPEED_CELL, 'x@q8_0': {'languages': ['en'], 'accuracy': {}}}
    side = {'_machine': 'M2', 'x@q8_0': SPEED_CELL}
    tts_bench.merge(_side_merge_setup(tmp_path, monkeypatch, main, side))
    got = tts_bench.load_results()
    assert got['_machine'] == 'M2' and got['x@q8_0']['performance'] == {'cpu': 1.0} and 'dropped@q8_0' not in got
