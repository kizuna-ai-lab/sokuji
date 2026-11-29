"""The measurement harness's model-free parts: sentence sampling, language coverage, the Handy-format writer and how a
dead cell is recorded. Run: <bench venv>/bin/python -m pytest native/tests/bench -q (see README.md)."""
import json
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
    # Every language a speech card lists, read from the catalog itself (voxcpm2's `tl` was missing).
    listed = {l for c in tts_bench.cards() for l in c['languages'] if l != 'multi'}
    assert sorted(listed - set(fleurs.FLEURS_CODE)) == []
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
