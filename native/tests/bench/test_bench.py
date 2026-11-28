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
    the rest: a cell already scored at the same sample count on the same device is kept; a missing one, or one scored
    at another count or on another device, is redone (results are keyed by card and precision, not by device)."""
    entry = {'accuracy': {
        'en': {'error': 1.0, 'nRequested': 5, 'device': 'vulkan'},
        'fr': {'missing': 'process died (signal 9)'},
        'de': {'error': 3.0, 'nRequested': 20, 'device': 'vulkan'},
        'ja': {'error': 2.0},                       # measured before cells recorded their sample count and device
    }}
    assert tts_bench.pending_langs(entry, ['en', 'fr', 'de', 'ja', 'ko'], 5, 'vulkan') == ['fr', 'de', 'ja', 'ko']
    assert tts_bench.pending_langs(entry, ['en', 'de'], 20, 'vulkan') == ['en']
    assert tts_bench.pending_langs(entry, ['en'], 5, 'cpu') == ['en']
    assert tts_bench.pending_langs({'accuracy': {}}, ['en'], 5, 'cpu') == ['en']


def test_a_machine_without_node_reads_a_dumped_card_list(tmp_path, monkeypatch):
    """The speed machine has no Node: SK_BENCH_CARDS names a JSON list dump-cards.ts wrote on another machine."""
    dump = tmp_path / 'cards.json'
    dump.write_text(json.dumps([{'id': 'a'}, {'id': 'b'}]))
    monkeypatch.setenv('SK_BENCH_CARDS', str(dump))
    monkeypatch.setattr(tts_bench.subprocess, 'run', lambda *a, **k: (_ for _ in ()).throw(AssertionError('ran npx')))
    assert [c['id'] for c in tts_bench.cards()] == ['a', 'b']
