"""Runs against a built tree: set SOKUJI_NATIVE_DIR to a stage dir (native/ci/build.sh does).
Without it, the load tests skip and only the pure-Python contract logic is exercised."""
import json
import os
import pathlib
import re
import subprocess
import sys
import warnings

import numpy as np
import pytest

import sokuji_native

_ffi = sokuji_native._ffi

HAVE_TREE = bool(os.environ.get("SOKUJI_NATIVE_DIR")) or (pathlib.Path(sokuji_native.__file__).parent / "_native" / "contract.json").exists()
needs_tree = pytest.mark.skipif(not HAVE_TREE, reason="no built native tree")


def test_contract_abi_must_match(tmp_path, monkeypatch):
    bad = tmp_path / "contract.json"
    bad.write_text(json.dumps({"abi": _ffi.SK_ABI_VERSION + 1, "version": "9.9.9"}))
    with pytest.raises(sokuji_native.NativeError) as e:
        sokuji_native._check_contract(bad)
    assert "ABI" in str(e.value)


def test_contract_ok(tmp_path):
    good = tmp_path / "contract.json"
    good.write_text(json.dumps({"abi": _ffi.SK_ABI_VERSION, "version": "0.1.0", "lane": "cpu"}))
    assert sokuji_native._check_contract(good)["lane"] == "cpu"


@needs_tree
def test_contract_backends_match_lane():
    """CMake scoping bug (fixed in slice5b task 3): a vulkan/metal build's contract.json
    used to advertise backends=["cpu"] regardless of the lane, because GGML_VULKAN/
    GGML_METAL — the cache variables native/CMakeLists.txt read to build this field — get
    re-forced OFF by transcribe.cpp's own CMakeLists.txt (from its TRANSCRIBE_VULKAN/
    TRANSCRIBE_METAL, deliberately OFF) after ggml_options.cmake already set them
    correctly. The real ggml build is unaffected (transcribe's clobber lands after ggml's
    own CMakeLists.txt already read the correct value), so only this manifest field lied."""
    c = sokuji_native.contract()
    lane = c["lane"]                    # "cpu" | "cpu-vulkan" | "metal"
    backends = c["backends"]
    assert "cpu" in backends
    if lane == "cpu-vulkan":
        assert "vulkan" in backends, backends
    elif lane == "metal":
        assert "metal" in backends, backends
    else:
        assert backends == ["cpu"], backends


@needs_tree
def test_version_and_engines():
    # Shape check, not a value pin (native crossed 0.x -> 1.0.0 at R37): the CMake
    # project version is a plain X.Y.Z, and the two places that hard-code it are
    # native/CMakeLists.txt and tests/test_common.cpp's own assert.
    assert re.fullmatch(r"\d+\.\d+\.\d+", sokuji_native.version())
    ev = sokuji_native.engine_versions()
    assert ev["ggml"] == "1.1.1"
    assert ev["transcribe"] == "0.6.0"
    assert ev["audiocpp"] == "0.9.6"
    assert ev["llama"] == "1.1.0"       # normalised: the upstream tag is v1.1.0


@needs_tree
def test_init_and_devices():
    lines = []
    sokuji_native.init(n_threads=2, log=lambda level, msg: lines.append((level, msg)))
    sokuji_native.init()                       # idempotent
    devs = sokuji_native.devices()
    assert devs and any(d.kind == "cpu" for d in devs)
    for d in devs:
        assert d.name and d.mem_total > 0
        assert sokuji_native.device_free_mem(d.index) > 0
    # A Metal build always has a Metal device (every Apple-Silicon Mac, the hosted macOS runner
    # included) and it must be reported as such, not as "other". Vulkan cannot be asserted
    # the same way: the Linux/Windows CI runners have no Vulkan device at all.
    if sokuji_native.engine_versions()["lane"] == "metal":
        assert any(d.kind == "metal" for d in devs), devs
    assert lines, "sk_init logs at least one line"


@needs_tree
def test_audio_families():
    families = sokuji_native.audio_families()
    # This build compiles in every audio.cpp family, including companions that ride
    # along with a selected one (controller Ruling 8), so the exact list is longer than
    # our ten targets — assert the ten required names are present and the list is sorted.
    # "silero_vad" stays in this set even though sokuji-native dropped sk_vad_*: audio.cpp
    # always compiles silero_vad in regardless of AUDIOCPP_MODELS (see upstreams.cmake), so
    # the family rides along unused, reported by sk_audio_families() but never called.
    required = {"index_tts2", "irodori_tts", "moss_tts_nano", "omnivoice", "pocket_tts",
                "qwen3_tts", "silero_vad", "supertonic", "voxcpm1", "voxcpm2"}
    assert required <= set(families)
    assert families == sorted(families)


@needs_tree
def test_bad_device_index_raises():
    sokuji_native.init()
    with pytest.raises(sokuji_native.NativeError):
        sokuji_native.device_free_mem(999)


@needs_tree
def test_device_profiles_one_per_device():
    sokuji_native.init()
    devs = sokuji_native.devices()
    profs = sokuji_native.device_profiles()
    assert [p.index for p in profs] == [d.index for d in devs]
    assert all(p.name == d.name and p.description == d.description for p, d in zip(profs, devs))
    cpu = next(p for p in profs if p.kind == "cpu")
    assert cpu.known and "=" in cpu.cpu_features and cpu.driver_name == ""
    assert isinstance(cpu.features, frozenset)
    for p in profs:
        assert p.features <= set(sokuji_native._ffi.FEATURE_BITS.values())


@needs_tree
def test_device_supports_ops_cpu_all_supported_and_errors():
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    cov = sokuji_native.device_supports_ops(cpu.index, "tts", "supertonic", ["f16", "f32"])
    assert cov.all_supported and cov.unsupported == () and len(cov.checked) > 0
    assert any(c.startswith("MUL_MAT[") and c.endswith("->f32") for c in cov.checked)
    with pytest.raises(sokuji_native.NativeError) as e:
        sokuji_native.device_supports_ops(cpu.index, "tts", "no-such-family", ["f16"])
    assert e.value.status == sokuji_native._ffi.SK_ERR_NOT_FOUND
    with pytest.raises(sokuji_native.NativeError):
        sokuji_native.device_supports_ops(cpu.index, "tts", "supertonic", [])
    # Fix round 1: a WEIGHT dtype whose block size does not divide the recorded ne0_src0 must
    # be skipped rather than asked (tts/index_tts2 has WEIGHT rows that are not 256-aligned,
    # some not even 32-aligned) — the call must still succeed and report full coverage.
    cov2 = sokuji_native.device_supports_ops(cpu.index, "tts", "index_tts2", ["q4_K", "q8_0", "f32"])
    assert cov2.all_supported


@needs_tree
def test_second_init_log_keeps_first_trampoline_alive():
    # sk_init stores the callback pointer from its first successful call only, so that
    # trampoline must stay referenced for the life of the process, and a later
    # init(log=...) must neither replace it nor pile up trampolines native never saw.
    def trampolines():
        return [o for o in sokuji_native._state.keepalive if isinstance(o, _ffi.LOG_CB)]

    sokuji_native.init(log=lambda level, msg: None)      # already initialised by an earlier test, or now
    assert len(trampolines()) == 1
    first = trampolines()[0]

    sokuji_native.init(log=lambda level, msg: None)      # a different sink: ignored, nothing retained
    sokuji_native.init()                                  # and a third call without one

    assert trampolines() == [first]


ASR_GGUF = os.environ.get("SK_TEST_ASR_GGUF")
STREAM_GGUF = os.environ.get("SK_TEST_ASR_STREAM_GGUF")
STYLE_GGUF = os.environ.get("SK_TEST_ASR_STYLE_GGUF")    # a cohere_v2 GGUF (Cohere Transcribe 2 or its nano)
TRANSLATE_GGUF = os.environ.get("SK_TEST_TRANSLATE_GGUF")
needs_asr = pytest.mark.skipif(not (HAVE_TREE and ASR_GGUF), reason="needs a built tree and SK_TEST_ASR_GGUF")
needs_stream = pytest.mark.skipif(not (HAVE_TREE and STREAM_GGUF), reason="needs a built tree and SK_TEST_ASR_STREAM_GGUF")
needs_style = pytest.mark.skipif(not (HAVE_TREE and STYLE_GGUF), reason="needs a built tree and SK_TEST_ASR_STYLE_GGUF")
needs_translate = pytest.mark.skipif(not (HAVE_TREE and TRANSLATE_GGUF), reason="needs a built tree and SK_TEST_TRANSLATE_GGUF")


def _jfk() -> np.ndarray:
    import wave
    path = os.environ.get("SK_TEST_SAMPLE_WAV") or str(
        pathlib.Path(__file__).resolve().parents[2] / "build" / "cpu" / "_deps" / "transcribe-src" / "samples" / "jfk.wav")
    with wave.open(path, "rb") as w:
        assert w.getframerate() == 16000 and w.getnchannels() == 1
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0


@needs_asr
def test_asr_load_run_cancel():
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    m = sokuji_native.asr_load(ASR_GGUF, cpu)
    assert m.capabilities.native_sample_rate == 16000 and "en" in m.capabilities.languages
    assert m.capabilities.supports_streaming is False
    assert m.capabilities.supports_transcript_style is False   # ABI 4: only cohere_v2 has it
    pcm = _jfk()
    text = m.run(pcm, "en")
    assert "ask not" in text.lower()
    assert m.run(pcm, "en", transcript_style="clean") == text   # a model without styles ignores the style
    with pytest.raises(ValueError):
        m.run(pcm, "en", transcript_style="tidy")
    assert m.run(pcm[:0], "en") == ""
    polls = []
    with pytest.raises(sokuji_native.NativeError) as e:
        m.run(pcm, None, on_poll=lambda: (polls.append(1), False)[1])
    assert e.value.status == sokuji_native._ffi.SK_ERR_CANCELLED and polls
    with pytest.raises(sokuji_native.NativeError):
        m.open_stream("en")                     # whisper cannot stream
    m.unload()
    m.unload()
    with pytest.raises(sokuji_native.NativeError):
        sokuji_native.asr_load("/nonexistent.gguf")


@needs_style
def test_asr_transcript_style_on_a_model_that_has_styles():
    sokuji_native.init()
    m = sokuji_native.asr_load(STYLE_GGUF)
    assert m.capabilities.supports_transcript_style is True
    pcm = _jfk()
    for style in ("verbatim", "clean"):
        assert "ask not" in m.run(pcm, "en", transcript_style=style).lower()
    m.unload()


@needs_stream
def test_asr_stream_prefix_and_finalize():
    sokuji_native.init()
    m = sokuji_native.asr_load(STREAM_GGUF)
    assert m.capabilities.supports_streaming
    pcm = _jfk()
    with pytest.raises(ValueError):
        m.open_stream("en", transcript_style="tidy")    # refused before a stream opens
    st = m.open_stream("en", transcript_style="verbatim")   # a model without styles ignores it
    other = m.open_stream("en")                 # 1.9.0: a second stream on the same model
    with pytest.raises(sokuji_native.NativeError):
        m.run(pcm, "en")                        # batch is refused while the first stream is open
    last = ""
    for off in range(0, len(pcm), 8000):
        t = st.feed(pcm[off:off + 8000])
        assert t.committed.startswith(last)
        last = t.committed
        other.feed(pcm[off:off + 8000])         # interleaved: each stream keeps its own state
    final = st.finalize()
    assert "country" in final.lower()
    assert other.finalize() == final
    other.close()
    with pytest.raises(sokuji_native.NativeError):
        st.feed(pcm[:8000])                     # closed after finalize
    st.close()
    st2 = m.open_stream()
    st2.feed(pcm[:8000])
    st2.close()                                 # abandon
    assert "ask not" in m.run(pcm, "en").lower()
    m.unload()


@needs_stream
def test_stream_keeps_model_alive():
    import gc
    sokuji_native.init()
    m = sokuji_native.asr_load(STREAM_GGUF)
    st = m.open_stream("en")
    pcm = _jfk()
    del m
    gc.collect()                                # the only remaining Python reference to the model is
    st.feed(pcm[:8000])                         # st._model; a dangling C handle here would crash
    st.close()
    del st
    gc.collect()                                # closing releases st._model too; this must not crash either


@needs_stream
def test_unload_with_open_stream_closes_it_first():
    """An explicit m.unload() while a stream is open must close the stream (header
    contract: a stream never outlives its model) — not leave a dangling C handle."""
    sokuji_native.init()
    m = sokuji_native.asr_load(STREAM_GGUF)
    st = m.open_stream("en")
    m.unload()
    with pytest.raises(sokuji_native.NativeError):
        st.feed(_jfk()[:8000])                  # closed, not use-after-free
    st.close()                                  # idempotent


def test_binding_lock_is_reentrant():
    """sk_init's log callback may call back into the binding (version(), say);
    _load() then re-acquires _lock on the same thread — RLock or deadlock."""
    with sokuji_native._lock:
        assert sokuji_native.version()


@needs_translate
def test_translate_chat_streams_and_suppresses_thinking():
    sokuji_native.init()
    t = sokuji_native.translate_load(TRANSLATE_GGUF, n_ctx=2048)
    pieces = []
    out = t.chat([{"role": "system", "content": "Translate the user's text from English to French. Output only the translation."},
                  {"role": "user", "content": "Good morning."}],
                 max_tokens=64, assistant_prefill="<think>\n\n</think>\n\n",
                 on_token=lambda p: pieces.append(p))
    assert out and "".join(pieces) == out
    assert "<think>" not in out
    t.unload()


@needs_translate
def test_translate_cancel_via_on_token():
    sokuji_native.init()
    t = sokuji_native.translate_load(TRANSLATE_GGUF, n_ctx=2048)
    seen = []
    def stop_after_two(p):
        seen.append(p)
        return len(seen) < 2
    with pytest.raises(sokuji_native.NativeError):
        t.chat([{"role": "user", "content": "Count from one to fifty in words."}],
               max_tokens=256, on_token=stop_after_two)
    assert len(seen) == 2
    # the handle survives a cancelled request
    out = t.complete("The capital of France is", max_tokens=8)
    assert out
    t.unload()


@needs_translate
def test_translate_unload_idempotent_and_del_safe():
    sokuji_native.init()
    t = sokuji_native.translate_load(TRANSLATE_GGUF)
    t.unload()
    t.unload()


# _make_cb is pure Python (no native call): construct a Translator with lib=None to
# exercise it directly, without a built tree. Header contract (sokuji_native.h,
# translation section, ~line 163): sk_text_cb is invoked once per decoded token piece
# and a piece MAY split a multibyte UTF-8 character across pieces -- concatenate before
# display. R41 regression: the binding used to decode each piece independently with
# .decode("utf-8", "replace"), so a byte-level BPE token boundary landing inside a
# multibyte character (routine for CJK output) turned it into U+FFFD in both the
# on_token stream and chat()/complete()'s joined return value.
def test_translate_make_cb_reassembles_utf8_split_across_pieces():
    t = sokuji_native.Translator(lib=None, handle=object())
    seen = []
    cb, got, flush = t._make_cb(lambda p: seen.append(p))

    # "こ" = E3 81 93, split after the first byte.
    assert cb(b"\xe3\x81", None) is True
    assert got == [] and seen == []          # nothing complete yet -- not even ""
    assert cb(b"\x93", None) is True
    assert got == ["こ"] and seen == ["こ"]      # こ

    # "にち" = E3 81 AB E3 81 A1, split mid-second-character.
    assert cb(b"\xe3\x81\xab\xe3", None) is True          # に completes; ち's lead byte pends
    assert cb(b"\x81\xa1", None) is True                   # ち completes

    # "は" = E3 81 AF, delivered whole in one piece.
    assert cb(b"\xe3\x81\xaf", None) is True

    flush()
    joined = "".join(got)
    assert joined == "こにちは"
    assert "".join(seen) == joined
    assert "�" not in joined
    assert "�" not in "".join(seen)


def test_translate_make_cb_cancel_via_on_token_still_works():
    t = sokuji_native.Translator(lib=None, handle=object())
    seen = []

    def stop_after_first(piece):
        seen.append(piece)
        return False

    cb, got, flush = t._make_cb(stop_after_first)
    assert cb("こんにちは".encode("utf-8"), None) is False
    assert seen == ["こんにちは"]
    assert got == ["こんにちは"]


def test_translate_make_cb_trailing_incomplete_utf8_flushes_to_one_replacement_char():
    t = sokuji_native.Translator(lib=None, handle=object())
    seen = []
    cb, got, flush = t._make_cb(lambda p: seen.append(p))

    assert cb(b"hello ", None) is True
    assert cb(b"\xe3\x81", None) is True     # generation ends mid-character
    assert got == ["hello "]                  # dangling lead bytes not emitted yet -- no crash
    flush()
    assert got == ["hello ", "�"]
    assert seen == ["hello ", "�"]


def test_translate_make_cb_ascii_stream_unaffected():
    t = sokuji_native.Translator(lib=None, handle=object())
    seen = []
    cb, got, flush = t._make_cb(lambda p: seen.append(p))

    for piece in (b"Hello", b", ", b"world", b"!"):
        assert cb(piece, None) is True
    flush()
    assert got == ["Hello", ", ", "world", "!"]
    assert seen == got
    assert "".join(got) == "Hello, world!"


TTS_SUPERTONIC_DIR = os.environ.get("SK_TEST_TTS_SUPERTONIC_DIR")
TTS_MOSS_DIR = os.environ.get("SK_TEST_TTS_MOSS_DIR")
TTS_QWEN3_DIR = os.environ.get("SK_TEST_TTS_QWEN3_DIR")
TTS_POCKET_DIR = os.environ.get("SK_TEST_TTS_POCKET_DIR")
TTS_OMNIVOICE_DIR = os.environ.get("SK_TEST_TTS_OMNIVOICE_DIR")
TTS_VOXCPM1_DIR = os.environ.get("SK_TEST_TTS_VOXCPM1_DIR")
TTS_VOXCPM2_DIR = os.environ.get("SK_TEST_TTS_VOXCPM2_DIR")
TTS_IRODORI_DIR = os.environ.get("SK_TEST_TTS_IRODORI_DIR")
TTS_INDEX_DIR = os.environ.get("SK_TEST_TTS_INDEX_DIR")
needs_tts_supertonic = pytest.mark.skipif(not (HAVE_TREE and TTS_SUPERTONIC_DIR), reason="needs a built tree and SK_TEST_TTS_SUPERTONIC_DIR")
needs_tts_moss = pytest.mark.skipif(not (HAVE_TREE and TTS_MOSS_DIR), reason="needs a built tree and SK_TEST_TTS_MOSS_DIR")
needs_tts_index = pytest.mark.skipif(not (HAVE_TREE and TTS_INDEX_DIR), reason="needs a built tree and SK_TEST_TTS_INDEX_DIR")


@pytest.mark.skipif(not HAVE_TREE, reason="needs a built tree")
def test_tts_mode_is_checked_before_the_model_loads():
    # ABI 3 (streaming design §5.3): mode 2 on a family without streaming is a caller error, before any file access.
    sokuji_native.init()
    with pytest.raises(sokuji_native.NativeError) as e:
        sokuji_native.tts_load("/nonexistent", "cosyvoice3", mode=sokuji_native.TTS_MODE_STREAMING)
    assert e.value.status == -1 and "has no streaming mode" in str(e.value)


@needs_tts_supertonic
def test_tts_supertonic_offline_mode():
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    t = sokuji_native.tts_load(TTS_SUPERTONIC_DIR, "supertonic", cpu, mode=sokuji_native.TTS_MODE_OFFLINE)
    try:
        assert not t.capabilities.streaming
        t.set_preset("M1")
        chunks = []
        samples, rate = t.synth(
            "Hello from the parity gate. This sentence is intentionally long enough to span more than "
            "one streaming chunk, so the cancel-and-resume test can exercise a genuine multi-chunk pull "
            "loop end to end, matching the exact chunk boundaries audio.cpp itself produces for an "
            "ordinary paragraph of prose sent through this interface.",
            language="en", on_chunk=lambda pcm, sr: chunks.append((len(pcm), sr)))
        assert rate == 44100 and len(samples) > 0 and len(chunks) == 1
    finally:
        t.unload()


@needs_tts_supertonic
def test_tts_supertonic_streams_presets_and_cancel():
    sokuji_native.init()
    # NULL device = engine auto (slice-3 ruling), which picks Metal on mac
    # lanes where supertonic aborts (R19 — ggml-metal-ops.cpp:204,
    # "unsupported op", inside synthesize_supertonic_chunk); this binding test
    # pins cpu explicitly, like the CTest (native/tests/test_tts.cpp) does.
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    t = sokuji_native.tts_load(TTS_SUPERTONIC_DIR, "supertonic", cpu)
    caps = t.capabilities
    assert caps.streaming and not caps.clones and caps.sample_rate == 44100
    names = t.presets()
    assert "M1" in names and len(names) >= 10
    t.set_preset("M1")
    chunks = []
    # Deviation from the brief's literal "Hello from the binding." (native/tests/test_tts.cpp
    # and task-1-report.md deviation 3): supertonic's default English text-chunk budget is
    # 300 codepoints (supertonic/session.cpp:build_chunk_requests), and streaming yields one
    # event per text chunk, so anything shorter than that is exactly 1 chunk regardless of
    # on_chunk — the len(chunks) >= 2 assertion below is unreachable with a short sentence.
    # Reusing the CTest's already-verified >300-char text here for parity between the two
    # test suites.
    samples, rate = t.synth(
        "Hello from the parity gate. This sentence is intentionally long enough to span more than "
        "one streaming chunk, so the cancel-and-resume test can exercise a genuine multi-chunk pull "
        "loop end to end, matching the exact chunk boundaries audio.cpp itself produces for an "
        "ordinary paragraph of prose sent through this interface.",
        language="en", on_chunk=lambda pcm, sr: chunks.append((len(pcm), sr)))
    assert rate == 44100 and len(samples) > 0 and len(chunks) >= 2
    assert samples.ndim == 1   # mono: numpy-natural 1-D, not a (frames, 1) column
    assert sum(n for n, _ in chunks) == len(samples)
    seen = []
    def stop_after_one(pcm, sr):
        seen.append(len(pcm))
        return False
    with pytest.raises(sokuji_native.NativeError):
        t.synth(
            "A longer sentence, long enough that a second streaming chunk would surely follow after the "
            "first one, is used here to make sure the callback returning false actually interrupts the "
            "pull loop before the remaining audio chunks are ever produced, rather than merely finishing "
            "a synthesis run that was always going to be a single chunk anyway.",
            language="en", on_chunk=stop_after_one)
    assert len(seen) == 1
    samples2, _ = t.synth("Still alive.", language="en")
    assert len(samples2) > 0
    t.unload()


@needs_tts_moss
def test_tts_moss_offline_and_clone():
    sokuji_native.init()
    # NULL device = engine auto (slice-3 ruling), which would pick Metal on
    # mac lanes; this is the CPU synth case (the GPU gate is
    # test_tts_synthesises_on_a_gpu_device below), so it pins cpu explicitly,
    # like the CTest (native/tests/test_tts.cpp) does.
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    t = sokuji_native.tts_load(TTS_MOSS_DIR, "moss_tts_nano", cpu, mode=sokuji_native.TTS_MODE_OFFLINE)
    assert not t.capabilities.streaming and t.capabilities.clones
    assert t.presets() == []
    samples, rate = t.synth("Hello from MOSS.")
    assert rate == 48000 and len(samples) > 0
    # moss_tts_nano's audio tokenizer output is stereo (confirmed against the official
    # audiocpp_cli's own --metrics output, native/tests/parity/): synth() must hand back a
    # numpy-natural 2-D (frames, channels) array, not a flat buffer mislabeled as mono.
    assert samples.ndim == 2 and samples.shape[1] == 2
    ref = np.sin(np.linspace(0, 2 * np.pi * 440, 24000)).astype(np.float32)
    t.set_voice(ref, 24000, ref_text="test")
    samples2, rate2 = t.synth("Hello again.")
    assert len(samples2) > 0
    assert samples2.ndim == 2 and samples2.shape[1] == 2
    # Ruling R23 (.superpowers/moss-eoc-verdict.md): moss_tts_nano samples its stop decision
    # instead of arg-maxing it, so a short utterance reaches real end-of-content well under
    # audio.cpp's 300-frame/24.000s max_new_frames cap (measured there: 2.6-3.7s) — where a
    # greedy build runs to the cap on every prompt, every time.
    #
    # Ruling R39 (2026-09-02, native/tests/test_tts.cpp, which has carried this guard since):
    # that sampled stream is deterministic per build (seed 0) but NOT across builds — another
    # compiler/libm shifts the logits by ULPs and the draw diverges — so any ONE prompt can
    # run long on some lane. A greedy regression trips BOTH prompts; sampling variance trips
    # at most one. The clone prompt is the likelier of the two: its reference is a synthetic
    # 440 Hz sine, a degenerate voice prompt. Measured at audio.cpp 0.7.1: the clone prompt
    # alone capped on linux-x64 (10.000s) and mac-arm64 (18.720s) while the plain prompt
    # stayed short on both, and both prompts stayed short on linux-arm64, mac-x64 and win-x64.
    # So: one long prompt is a warning, two is the failure.
    plain_s = samples.shape[0] / rate
    clone_s = samples2.shape[0] / rate2
    long_prompts = [name for name, secs in (("plain", plain_s), ("clone", clone_s)) if secs >= 10.0]
    if long_prompts:
        warnings.warn(
            f"moss synth ran long on {'/'.join(long_prompts)} "
            f"(plain {plain_s:.3f}s, clone {clone_s:.3f}s) — R23 sampling variance on this build?",
            stacklevel=1)
    assert len(long_prompts) < 2, (
        f"both moss prompts ran to the cap (plain {plain_s:.3f}s, clone {clone_s:.3f}s): "
        "that is the greedy-decode shape R23 replaced, not sampling variance")
    t.unload()
    t.unload()


# The four families added on 2026-09-03. One CPU synth per family, same shape as the two
# hand-written tests above and pinned to the CPU device because these ARE the CPU synth
# cases; the GPU gate for all nine families is test_tts_synthesises_on_a_gpu_device below
# (their catalog.py _TTS_TIER_OVERRIDES rows came from that fleet run, commit 2f2b28bc).
#
# (family, env var, model dir, text, language, expected rate, needs a reference clip).
# The text is in a language the family actually covers — irodori_tts is Japanese-only, and
# for index_tts2 the language is what picks its <|lang|> prefix (left unset its tokenizer
# guesses "zh for Han text, else en"). index_tts2 is the one family whose reference clip is
# MANDATORY ("IndexTTS2 request requires --voice-ref or voice.speaker.audio"), and a clone
# reference has to be real speech, so — exactly like the GPU runner below — supertonic
# synthesizes one on the CPU device first rather than passing a sine wave off as a voice.
NEW_CPU_TTS_FAMILIES = [
    ("voxcpm1", "SK_TEST_TTS_VOXCPM1_DIR", TTS_VOXCPM1_DIR, "Hello from VoxCPM.", "en", 16000, False),
    ("voxcpm2", "SK_TEST_TTS_VOXCPM2_DIR", TTS_VOXCPM2_DIR, "你好，世界。", "zh", 48000, False),
    ("irodori_tts", "SK_TEST_TTS_IRODORI_DIR", TTS_IRODORI_DIR, "こんにちは、世界。", "ja", 48000, False),
    ("index_tts2", "SK_TEST_TTS_INDEX_DIR", TTS_INDEX_DIR, "Hello from IndexTTS.", "en", 22050, True),
]


# Batch 1 of the audio.cpp speech families (spec docs/superpowers/specs/2026-11-28-audiocpp-tts-families-design.md;
# facts per family in work/native-ggml1/batch1-facts.md). One row per family string sk_tts_load takes:
# (family, env var, text, language, rate, clones, transcript required, built-in voices, voice to set).
# voice: None = bare synth; "preset" = the first built-in voice; "clip" = a real-speech clip with its transcript.
# lfm3_audio.json ui.builtin_voices with its default (american_english_female) first, as sk_tts_request.cpp lists them.
LFM3_VOICES = ["american_english_female"] + [v for v in (f"{slug}_{sex}" for slug in (
    "arabic", "danish", "german", "greek", "british_english", "american_english", "finnish", "french", "hebrew", "italian",
    "japanese", "korean", "dutch", "polish", "portuguese", "spanish", "swedish", "turkish", "chinese")
    for sex in ("female", "male")) if v != "american_english_female"]

BATCH1_TTS = [
    ("ming3_tts", "SK_TEST_TTS_MING3_DIR", "Hello from Ming.", "en", 44100, True, False,
     ["US_Emma", "US_James", "UK_George", "UK_Charlotte"], None),
    ("m5_tts_voiceclone", "SK_TEST_TTS_M5_CLONE_DIR", "Hello from M5.", "en", 24000, True, True, [], "clip"),
    ("m5_tts_customvoice", "SK_TEST_TTS_M5_CUSTOM_DIR", "Hello from M5.", "en", 24000, False, False, ["1"], "preset"),
    ("cosyvoice3", "SK_TEST_TTS_COSYVOICE3_DIR", "Hello from CosyVoice.", "en", 24000, True, False, [], "clip"),
    ("fireredtts3_base", "SK_TEST_TTS_FIRERED_BASE_DIR", "Hello from FireRed.", "en", 24000, True, False, [], "clip"),
    ("fireredtts3_instruct", "SK_TEST_TTS_FIRERED_INSTRUCT_DIR", "Hello from FireRed.", "en", 24000, True, False, [], "clip"),
    # The backbone GGUF itself: its two companions are found next to it.
    ("zonos3", "SK_TEST_TTS_ZONOS3_GGUF", "Hello from Zonos.", "en", 44100, True, False, [], None),
    # A clip with its transcript, as the app sends: zonos3 refuses a transcript, so the planner must drop it.
    ("zonos3", "SK_TEST_TTS_ZONOS3_GGUF", "Hello from Zonos.", "en", 44100, True, False, [], "clip"),
    # Audio8: bare synthesis, and a clip, which needs its transcript (both checkpoints share the family).
    ("audio8_tts", "SK_TEST_TTS_AUDIO8_REALISTIC_DIR", "Hello from Audio8.", "en", 44100, True, True, [], None),
    ("audio8_tts", "SK_TEST_TTS_AUDIO8_REALISTIC_DIR", "Hello from Audio8.", "en", 44100, True, True, [], "clip"),
    ("audio8_tts", "SK_TEST_TTS_AUDIO8_PREVIEW_DIR", "Hello from Audio8.", "en", 44100, True, True, [], None),
    # LFM3-Audio: the backbone GGUF itself (its mmproj sits next to it); 38 built-in voices, no cloning.
    ("lfm3_audio", "SK_TEST_TTS_LFM3_GGUF", "Hello from LFM.", "en", 24000, False, False, LFM3_VOICES, "preset"),
]


# Batch 2 (work/native-ggml1/batch2-facts.md), same columns. kokoro_tts.json ui.builtin_voices, af_heart first.
KOKORO_VOICES = ["af_heart"] + [v for v in (
    "af_alloy af_aoede af_bella af_heart af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky am_adam am_echo "
    "am_eric am_fenrir am_liam am_michael am_onyx am_puck am_santa bf_alice bf_emma bf_isabella bf_lily bm_daniel "
    "bm_fable bm_george bm_lewis ef_dora em_alex em_santa ff_siwis hf_alpha hf_beta hm_omega hm_psi if_sara im_nicola "
    "jf_alpha jf_gongitsune jf_nezumi jf_tebukuro jm_kumo pf_dora pm_alex pm_santa zf_xiaobei zf_xiaoni zf_xiaoxiao "
    "zf_xiaoyi zm_yunjian zm_yunxi zm_yunxia zm_yunyang").split() if v != "af_heart"]

# kitten_tts2.json's voice_id enum, Bruno (its default) first.
KITTEN_VOICES = ["Bruno", "Bella", "Jasper", "Luna", "Rosie", "Hugo", "Kiki", "Leo", "Matthew", "Elliot", "Willow", "Dolores", "Victor", "Dante", "Alfred", "Saoirse", "Claire", "Raven", "Marcus", "Herbert", "Diana", "Laurence", "Maeve", "Walter", "Edith", "Miles", "Grace", "Reginald", "Iris", "Frank", "Serena", "Julian", "Eleanor", "Otis", "Vincent", "Martha", "Sable", "Victoria", "PreparedBruno", "Arabic", "Chinese", "French", "German", "Hindi", "Italian", "Portuguese", "Russian", "Spanish", "AirportAnnouncer", "ArabicChildSchool", "ArabicFalconer", "ArabicMother", "ArabicNews", "AudiobookNarratorFemale", "BoredTeenager", "CalmHostageNegotiator", "ChineseKidSpringFestival", "ChineseLivestreamSeller", "ChineseNewsCctv", "ChineseXianxiaMaster", "DutchBaker", "DutchGrandpaStory", "DutchWeatherPresenter", "FairytaleNarratorWhimsical", "FrenchDocumentary", "FrenchGrandmereRecette", "FrenchTeacher", "FrenchWaiter", "GermanKidBirthday", "GermanKneipe", "GermanProfessor", "GermanTrainAnnouncement", "GrandmaBedtimeStory", "GriefEulogy", "HindiBollywoodDrama", "HindiCollegeFriends", "HindiDadiKahani", "HindiYogaTeacher", "IndonesianNewsAnchor", "IndonesianTourGuide", "ItalianChildSchool", "ItalianFashionDesigner", "ItalianFootballFan", "ItalianGondolier", "ItalianNonnaKitchen", "ItalianOperaTenor", "JapaneseAnimeHeroine", "JapaneseGrandma", "JapaneseSalarymanApology", "JapaneseTrainConductor", "KoreanGrandpaAdvice", "KoreanKdramaConfession", "KoreanNewsAnchor", "LittleGirlExplaining", "NervousFirstDate", "NewsAnchorFemale", "PilotCabinAnnouncement", "PolishBabciaPierogi", "PolishMountainGuide", "PolishNewsAnchor", "PolishPoetryStudent", "PortugueseBeach", "PortugueseBusiness", "PortugueseFado", "PortugueseGrandpaFarm", "PortugueseKidFutebol", "PortugueseNewsAnchor", "RussianBabushka", "RussianFairyTale", "RussianHockeyCheer", "RussianLiteratureTeacher", "RussianSpaceControl", "RussianTaxiDriver", "SarcasticCoworker", "SchoolboyPresentation", "SpanishAbuela", "SpanishBreakupSad", "SpanishChildCuento", "SpanishNews", "SpanishTango", "TurkishFisherman", "TurkishGrandmaCooking", "TurkishNewsAnchor", "WeatherPresenterCheerful"]

BATCH2_TTS = [
    ("chatterbox", "SK_TEST_TTS_CHATTERBOX_DIR", "Hello from Chatterbox.", "en", 24000, True, False, [], "clip"),
    ("magpie_tts", "SK_TEST_TTS_MAGPIE_DIR", "Hello from Magpie.", "en", 22050, False, False,
     ["Aria", "Jason", "John", "Leo", "Sofia"], "preset"),
    # Kokoro phonemizes through the eSpeak-ng data beside the library: the voice follows the language (af_heart).
    ("kokoro_tts", "SK_TEST_TTS_KOKORO_DIR", "Hello from Kokoro.", "en", 24000, False, False, KOKORO_VOICES, None),
    # The MioTTS GGUF itself: its MioCodec sits next to it.
    ("miotts", "SK_TEST_TTS_MIOTTS_GGUF", "Hello from Mio.", "en", 44100, True, False, [], "clip"),
    ("dots_tts_soar", "SK_TEST_TTS_DOTS_SOAR_DIR", "Hello from dots.", "en", 48000, True, False, [], "clip"),
    ("dots_tts_mf", "SK_TEST_TTS_DOTS_MF_DIR", "Hello from dots.", "en", 48000, True, False, [], "clip"),
    ("vibevoice", "SK_TEST_TTS_VIBEVOICE_DIR", "Hello from VibeVoice.", "en", 24000, True, False, [], "clip"),
    ("voxmel_tts", "SK_TEST_TTS_VOXMEL_DIR", "Hello from VoxMel.", "en", 24000, True, True, [], None),
    ("voxmel_tts", "SK_TEST_TTS_VOXMEL_DIR", "Hello from VoxMel.", "en", 24000, True, True, [], "clip"),
    ("plapre", "SK_TEST_TTS_PLAPRE_DIR", "Hej fra Plapre.", "da", 24000, True, False, ["tor", "ida", "liv", "ask", "kaj"], "preset"),
    # LFM2.5-Audio: the backbone GGUF itself (mmproj, vocoder and tokenizer sit next to it).
    ("lfm2_audio_en", "SK_TEST_TTS_LFM2_GGUF", "Hello from LFM.", "en", 24000, False, False,
     ["us_male", "us_female", "uk_male", "uk_female"], "preset"),
    ("lfm2_audio_ja", "SK_TEST_TTS_LFM2_JP_GGUF", "こんにちは、元気ですか。", "ja", 24000, False, False, [], None),
    # Kept by the owner (card 71b1aa15). GLM-TTS needs a clip and its transcript; Kitten's voice follows the language.
    ("glm_tts", "SK_TEST_TTS_GLM_DIR", "Hello from GLM.", "en", 24000, True, True, [], "clip"),
    ("kitten_tts2", "SK_TEST_TTS_KITTEN_DIR", "Hello from Kitten.", "en", 24000, True, True, KITTEN_VOICES, None),
    ("neutts", "SK_TEST_TTS_NEUTTS_DIR", "Hello from NeuTTS.", "en", 24000, False, False,
     ["emily", "dave", "greta", "jo", "juliette", "mateo", "paul", "sophie", "steven"], "preset"),
]


# Streaming design §5.2: every family whose audio.cpp spec lists streaming opens a streaming session, OmniVoice aside.
STREAMING_FAMILIES = {
    "moss_tts_nano", "supertonic", "voxcpm1", "voxcpm2", "qwen3_tts", "pocket_tts", "irodori_tts", "index_tts2",
    "ming3_tts", "m5_tts_voiceclone", "m5_tts_customvoice", "zonos3", "audio8_tts", "lfm3_audio", "kokoro_tts",
    "dots_tts_soar", "dots_tts_mf", "vibevoice", "vibevoice_7b", "plapre", "lfm2_audio_en", "lfm2_audio_ja", "neutts",
    # batch 3: the four whose spec streams; kitten_tts, inflect_v2, piper_tts, sanoTTS, tiny_voca, chatterbox_turbo do not.
    "gradium_phonon", "pocket_tts_small", "soprano_tts", "sopro_tts",
    # batch 4: the four whose spec streams; outetts does not.
    "breeze_tts", "fish_audio", "voxtral_tts", "zipvoice",
}

# Batch 3 (work/native-ggml1/batch3-facts-a.md and batch3-facts-b.md), same columns. Each directory holds exactly the
# default rung's files at the card's pinned revision. KittenTTS Mini 0.8's eight voices, Leo (its default) first.
KITTEN08_VOICES = ["Leo", "Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki"]

BATCH3_TTS = [
    # Kitten, Inflect, Piper and sanoTTS reach the eSpeak-ng data beside the library through their session option.
    ("kitten_tts", "SK_TEST_TTS_KITTEN08_DIR", "Hello from Kitten.", "en", 24000, False, False, KITTEN08_VOICES, "preset"),
    ("inflect_v2", "SK_TEST_TTS_INFLECT_DIR", "Hello from Inflect.", "en", 24000, False, False, [], None),
    ("piper_tts", "SK_TEST_TTS_PIPER_DIR", "Hello from Piper.", "en", 22050, False, False, [], None),
    # One voice per file, loaded with its language (LOAD_LANGUAGE): heart-nano is English, the piperlite voice German.
    ("sanotts_nano", "SK_TEST_TTS_SANOTTS_NANO_DIR", "Hello from sano.", "en", 24000, False, False, [], None),
    ("sanotts_piperlite", "SK_TEST_TTS_SANOTTS_DE_DIR", "Hallo von sano.", "de", 22050, False, False, [], None),
    ("soprano_tts", "SK_TEST_TTS_SOPRANO_DIR", "Hello from Soprano.", "en", 32000, False, False, [], None),
    # Sopro and Pocket TTS Small are strict and take no transcript: the clip rows send one, as the app does, and the
    # planner must drop it (plan Review Focus 1).
    ("sopro_tts", "SK_TEST_TTS_SOPRO_DIR", "Hello from Sopro.", "en", 24000, True, False, [], "clip"),
    ("tiny_voca", "SK_TEST_TTS_TINYVOCA_DIR", "Hello from tiny voca.", "en", 24000, False, False, ["M2", "F2"], "preset"),
    # Gradium speaks its default-voice.safetensors, Pocket TTS Small its embeddings/alba.safetensors, when no voice is set.
    ("gradium_phonon", "SK_TEST_TTS_GRADIUM_DIR", "Hello from Gradium.", "en", 24000, False, False, [], None),
    ("pocket_tts_small", "SK_TEST_TTS_POCKET_SMALL_DIR", "Hello from Pocket.", "en", 24000, True, False, [], None),
    ("pocket_tts_small", "SK_TEST_TTS_POCKET_SMALL_DIR", "Hello from Pocket.", "en", 24000, True, False, [], "clip"),
    ("chatterbox_turbo", "SK_TEST_TTS_CHATTERBOX_TURBO_DIR", "Hello from Chatterbox.", "en", 24000, False, False, [], None),
]

# sk_tts_options.language per model directory: a sanoTTS voice is loaded with its own language (sk_tts_request.cpp).
LOAD_LANGUAGE = {"SK_TEST_TTS_SANOTTS_NANO_DIR": "en", "SK_TEST_TTS_SANOTTS_DE_DIR": "de"}

# Batch 4 (work/native-ggml1/batch4-facts.md, cited B4§n; VieNeu deferred, kizuna-ai-lab/sokuji#911), same columns. Each
# directory holds exactly the default rung's files at the card's pinned revision. voxtral_tts.json's voice_id enum,
# casual_male (its default) first.
VOXTRAL_VOICES = ["casual_male", "casual_female", "cheerful_female", "neutral_female", "neutral_male", "pt_male",
                  "pt_female", "nl_male", "nl_female", "it_male", "it_female", "fr_male", "fr_female", "es_male",
                  "es_female", "de_male", "de_female", "ar_male", "hi_male", "hi_female"]

BATCH4_TTS = [
    # OuteTTS, ZipVoice, Breeze and Fish need a clip and its transcript, the helper's (plan Review Focus 1).
    ("outetts", "SK_TEST_TTS_OUTETTS_DIR", "Hello from OuteTTS.", "en", 24000, True, True, [], "clip"),
    ("zipvoice", "SK_TEST_TTS_ZIPVOICE_DIR", "Hello from ZipVoice.", "en", 24000, True, True, [], "clip"),
    # The English clip voices Chinese text: ZipVoice finds Chinese from the text itself (B4§10.6).
    ("zipvoice", "SK_TEST_TTS_ZIPVOICE_DIR", "你好，世界。今天天气很好。", "zh", 24000, True, True, [], "clip"),
    # Voxtral drops a clip and speaks a preset: the one chosen, or with none its language's (French: fr_male).
    ("voxtral_tts", "SK_TEST_TTS_VOXTRAL_DIR", "Hello from Voxtral.", "en", 24000, False, False, VOXTRAL_VOICES, "preset"),
    ("voxtral_tts", "SK_TEST_TTS_VOXTRAL_DIR", "Bonjour de la part de Voxtral.", "fr", 24000, False, False,
     VOXTRAL_VOICES, None),
    ("breeze_tts", "SK_TEST_TTS_BREEZE_DIR", "Hello from Breeze.", "en", 24000, True, True, [], "clip"),
    # Fish speaks at its codec's default 44.1 kHz (B4§4.1).
    ("fish_audio", "SK_TEST_TTS_FISH_DIR", "Hello from Fish.", "en", 44100, True, True, [], "clip"),
]

TTS_ROWS = BATCH1_TTS + BATCH2_TTS + BATCH3_TTS + BATCH4_TTS


def _row_ids(rows):
    """<model dir>-<voice>, and -<language> on a row whose first two parts another row shares (zipvoice in en and zh)."""
    base = [f"{r[1].removeprefix('SK_TEST_TTS_').removesuffix('_DIR').removesuffix('_GGUF').lower()}-{r[8] or 'bare'}"
            for r in rows]
    return [f"{b}-{r[3]}" if base.count(b) > 1 else b for b, r in zip(base, rows)]


@pytest.mark.parametrize(
    "family,env_name,text,language,rate,clones,transcript,presets,voice",
    TTS_ROWS,
    ids=_row_ids(TTS_ROWS),
)
def test_tts_batch1_family_speaks_on_cpu(family, env_name, text, language, rate, clones, transcript, presets, voice):
    model_dir = os.environ.get(env_name)
    if not HAVE_TREE:
        pytest.skip("needs a built tree")
    if not model_dir:
        pytest.skip(f"needs {env_name}")
    if voice == "clip" and not TTS_SUPERTONIC_DIR:
        pytest.skip(f"{family} needs SK_TEST_TTS_SUPERTONIC_DIR for a reference clip")
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    clip = _cpu_reference_clip() if voice == "clip" else None
    t = sokuji_native.tts_load(model_dir, family, cpu, language=LOAD_LANGUAGE.get(env_name))
    try:
        caps = t.capabilities
        assert (caps.clones, caps.transcript_required, caps.sample_rate) == (clones, transcript, rate)
        assert caps.streaming == (family in STREAMING_FAMILIES)
        assert t.presets() == presets
        if voice == "preset":
            t.set_preset(presets[0])
        elif clip is not None:
            t.set_voice(clip[0], clip[1], ref_text=clip[2])
        samples, out_rate = t.synth(text, language=language)
    finally:
        t.unload()
    assert out_rate == rate
    seconds = samples.shape[0] / out_rate
    assert 0.3 < seconds < 15.0
    assert float(np.max(np.abs(samples))) > 0.05


# Streaming design §5.1: every streaming family delivers its audio as it is made. One row per streaming family
# string: (family, env var, voice, language); voice None = bare, "clip" = the CPU reference clip, else a preset.
# The families that stream in frames (more than one chunk per sentence); the others stream one text chunk per sentence.
FRAME_FAMILIES = {
    "moss_tts_nano", "qwen3_tts", "pocket_tts", "m5_tts_voiceclone", "m5_tts_customvoice", "ming3_tts", "zonos3",
    "lfm3_audio", "lfm2_audio_en", "lfm2_audio_ja", "neutts", "voxcpm1", "voxcpm2", "dots_tts_soar", "dots_tts_mf",
    "vibevoice",
    # batch 3: Gradium and Pocket TTS Small an 80 ms frame each, Sopro about 0.68 s (soprano: one text chunk).
    "gradium_phonon", "pocket_tts_small", "sopro_tts",
    # batch 4: Breeze 1, 2, 4 ... up to 16 frames an event, Fish one decoded segment, Voxtral one codec flush (B4 cross-family,
    # Streaming); ZipVoice one 128-character text chunk.
    "breeze_tts", "fish_audio", "voxtral_tts",
}
STREAM_TEXT = {
    "en": "The train to the airport leaves in ten minutes. Please take your bags and follow me to platform four.",
    "zh": "去机场的火车十分钟后出发。请带好您的行李，跟我到四号站台。",
    "ja": "空港行きの電車は十分後に出発します。荷物を持って、四番線までついてきてください。",
    "da": "Toget til lufthavnen kører om ti minutter. Tag venligst jeres tasker og følg med mig til spor fire.",
}


def _streaming_rows():
    # The families outside the batch tables; pocket_tts speaks its "alba" voice; qwen3_tts and index_tts2 need a clip.
    rows = [("moss_tts_nano", "SK_TEST_TTS_MOSS_DIR", None, "en"), ("supertonic", "SK_TEST_TTS_SUPERTONIC_DIR", "M1", "en"),
            ("qwen3_tts", "SK_TEST_TTS_QWEN3_DIR", "clip", "en"), ("pocket_tts", "SK_TEST_TTS_POCKET_DIR", "alba", "en"),
            ("voxcpm1", "SK_TEST_TTS_VOXCPM1_DIR", None, "en"), ("voxcpm2", "SK_TEST_TTS_VOXCPM2_DIR", None, "zh"),
            ("irodori_tts", "SK_TEST_TTS_IRODORI_DIR", None, "ja"), ("index_tts2", "SK_TEST_TTS_INDEX_DIR", "clip", "en")]
    seen = {r[0] for r in rows}
    for family, env_name, _text, language, _rate, _clones, _transcript, presets, voice in TTS_ROWS:
        if family in STREAMING_FAMILIES and family not in seen:
            seen.add(family)
            rows.append((family, env_name, presets[0] if voice == "preset" else voice, language))
    return rows


@pytest.mark.parametrize("family,env_name,voice,language", _streaming_rows(), ids=[r[0] for r in _streaming_rows()])
def test_tts_streaming_family_delivers_chunks(family, env_name, voice, language):
    model_dir = os.environ.get(env_name)
    if not HAVE_TREE:
        pytest.skip("needs a built tree")
    if not model_dir:
        pytest.skip(f"needs {env_name}")
    if voice == "clip" and not TTS_SUPERTONIC_DIR:
        pytest.skip(f"{family} needs SK_TEST_TTS_SUPERTONIC_DIR for a reference clip")
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    clip = _cpu_reference_clip() if voice == "clip" else None
    t = sokuji_native.tts_load(model_dir, family, cpu)
    try:
        assert t.capabilities.streaming
        if clip is not None:
            t.set_voice(clip[0], clip[1], ref_text=clip[2])
        elif voice:
            t.set_preset(voice)
        chunks = []
        samples, rate = t.synth(STREAM_TEXT[language], language=language,
                                on_chunk=lambda pcm, sr: chunks.append(pcm.size))
        print(f"STREAM_CHUNKS {family} {len(chunks)} chunks {samples.shape[0] / rate:.2f} s")
        assert len(chunks) >= (2 if family in FRAME_FAMILIES else 1)
        assert sum(chunks) == samples.size
    finally:
        t.unload()


@needs_tts_moss
def test_tts_moss_streams_cancels_and_resumes(monkeypatch):
    # The runs are compared for equality, so the seed every synthesis would otherwise draw at random is fixed.
    monkeypatch.setenv("SOKUJI_TTS_SEED", "0")
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    t = sokuji_native.tts_load(TTS_MOSS_DIR, "moss_tts_nano", cpu)
    try:
        text = "Hello from MOSS. This sentence streams in frames."
        chunks = []
        t.synth(text, language="en", on_chunk=lambda pcm, sr: chunks.append(pcm.size))
        assert len(chunks) >= 2
        # A fresh handle's first run differs from every later one (offline too); runs 2, 3, ... are identical.
        before, _ = t.synth(text, language="en")
        with pytest.raises(sokuji_native.NativeError) as e:
            t.synth(text, language="en", on_chunk=lambda pcm, sr: False)
        assert e.value.status == sokuji_native._ffi.SK_ERR_CANCELLED
        again, _ = t.synth(text, language="en")
        assert np.array_equal(before, again)
    finally:
        t.unload()


# Owner, 2026-12-01: every synthesis draws its own seed, and SOKUJI_TTS_SEED fixes one for measurements and tests.
# supertonic gets a seed the library draws (its own default is a fixed 1234); moss_tts_nano and pocket_tts draw their own
# (pocket_tts at each prepare), so no seed is sent to them.
@pytest.mark.parametrize("family,env_name,voice", [
    ("supertonic", "SK_TEST_TTS_SUPERTONIC_DIR", "M1"),
    ("moss_tts_nano", "SK_TEST_TTS_MOSS_DIR", None),
    ("pocket_tts", "SK_TEST_TTS_POCKET_DIR", "alba"),
], ids=["supertonic", "moss", "pocket"])
def test_tts_seed_is_random_unless_fixed(family, env_name, voice, monkeypatch):
    model_dir = os.environ.get(env_name)
    if not HAVE_TREE:
        pytest.skip("needs a built tree")
    if not model_dir:
        pytest.skip(f"needs {env_name}")
    monkeypatch.delenv("SOKUJI_TTS_SEED", raising=False)
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    t = sokuji_native.tts_load(model_dir, family, cpu, mode=sokuji_native.TTS_MODE_OFFLINE)
    try:
        if voice:
            t.set_preset(voice)
        text = "The seed decides how this sentence sounds."
        t.synth(text, language="en")   # a fresh handle's first run differs from later ones (MOSS), whatever the seed
        a, _ = t.synth(text, language="en")
        b, _ = t.synth(text, language="en")
        assert not np.array_equal(a, b), "two syntheses with no fixed seed are the same"
        monkeypatch.setenv("SOKUJI_TTS_SEED", "0")
        c, _ = t.synth(text, language="en")
        d, _ = t.synth(text, language="en")
        assert np.array_equal(c, d), "two syntheses with SOKUJI_TTS_SEED=0 differ"
        monkeypatch.setenv("SOKUJI_TTS_SEED", "seven")
        with pytest.raises(sokuji_native.NativeError) as e:
            t.synth(text, language="en")
        assert e.value.status == sokuji_native._ffi.SK_ERR_INVALID_ARGUMENT and "SOKUJI_TTS_SEED" in str(e.value)
    finally:
        t.unload()


@pytest.mark.parametrize("text", [
    "Hello from Soprano.",
    "The weather today is lovely and warm, friend.",
    "She walked down the long road toward the old village, thinking about all that had happened since the spring and wondering who would remember her.",
], ids=["19-chars", "45-chars", "145-chars"])
def test_soprano_stops_with_its_text(text):
    """Soprano's EOS sampling can run to the 512-frame limit (about 33 s, batch-3 A§5.8): speech must end with its text."""
    model_dir = os.environ.get("SK_TEST_TTS_SOPRANO_DIR")
    if not HAVE_TREE:
        pytest.skip("needs a built tree")
    if not model_dir:
        pytest.skip("needs SK_TEST_TTS_SOPRANO_DIR")
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    t = sokuji_native.tts_load(model_dir, "soprano_tts", cpu)
    try:
        samples, out_rate = t.synth(text, language="en")
    finally:
        t.unload()
    seconds = samples.shape[0] / out_rate
    assert seconds < len(text) / 6 + 1, f"{len(text)} characters ran for {seconds:.1f} s"


def _cpu_reference_clip():
    """A real-speech reference clip plus its transcript, synthesized with supertonic on the
    CPU device. Returns (pcm, rate, text)."""
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    ref_text = "The quick brown fox jumps over the lazy dog."
    ref = sokuji_native.tts_load(TTS_SUPERTONIC_DIR, "supertonic", cpu)
    try:
        ref.set_preset("M1")
        pcm, rate = ref.synth(ref_text, language="en")
    finally:
        ref.unload()
    if pcm.ndim > 1:
        pcm = pcm.mean(axis=1)
    return np.ascontiguousarray(pcm, dtype=np.float32), int(rate), ref_text


@pytest.mark.parametrize(
    "family,env_name,model_dir,text,language,rate,needs_ref",
    NEW_CPU_TTS_FAMILIES,
    ids=[row[0] for row in NEW_CPU_TTS_FAMILIES],
)
def test_tts_new_family_synthesises_on_cpu(family, env_name, model_dir, text, language, rate, needs_ref):
    if not HAVE_TREE:
        pytest.skip("needs a built tree")
    if not model_dir:
        pytest.skip(f"needs {env_name}")
    if needs_ref and not TTS_SUPERTONIC_DIR:
        pytest.skip(f"{family} is clone-only and needs SK_TEST_TTS_SUPERTONIC_DIR for a reference clip")
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    voice = _cpu_reference_clip() if needs_ref else None

    t = sokuji_native.tts_load(model_dir, family, cpu)
    try:
        caps = t.capabilities
        assert caps.clones and not caps.transcript_required
        assert caps.sample_rate == rate
        # None of the four exposes built-in voices, so the preset list is authoritative-empty.
        assert t.presets() == []
        if voice is not None:
            t.set_voice(voice[0], voice[1], ref_text=voice[2])
        samples, out_rate = t.synth(text, language=language)
    finally:
        t.unload()

    assert out_rate == rate
    frames = int(samples.shape[0])
    assert frames > 0
    # Non-silent audio of a plausible length for one short sentence. The upper bound is the
    # "did not run away to the decoder's token cap" check the CPU MOSS test makes too.
    assert 0.3 < frames / out_rate < 20.0
    assert float(np.max(np.abs(samples))) > 0.01


@pytest.mark.parametrize(
    "family,env_name,model_dir,text,language,rate",
    [(f, e, d, t, l, r) for f, e, d, t, l, r, _needs_ref in NEW_CPU_TTS_FAMILIES],
    ids=[row[0] for row in NEW_CPU_TTS_FAMILIES],
)
def test_tts_new_family_accepts_a_clip_that_carries_a_transcript(
        family, env_name, model_dir, text, language, rate):
    """Every one of the four takes a reference clip, and the renderer attaches a transcript
    to every clip it has one for out of ONE shared clip store (LocalNativeClient's
    setReferenceVoice) — so a clip saved for OmniVoice can be applied to any of these next.
    None of the four is transcript_required, so the transcript is never NEEDED here; the
    point is that carrying one must not break the synth.

    It did: sk_tts_synth forwarded the transcript as the "reference_text" request OPTION for
    every family, and irodori_tts validates request options against its own model spec,
    which declares no reference_text — "unknown Irodori-TTS request option: reference_text",
    on a clip the family would otherwise have accepted. The no-transcript case above cannot
    see this, hence this second pass."""
    if not HAVE_TREE:
        pytest.skip("needs a built tree")
    if not model_dir:
        pytest.skip(f"needs {env_name}")
    if not TTS_SUPERTONIC_DIR:
        pytest.skip("needs SK_TEST_TTS_SUPERTONIC_DIR for a real-speech reference clip")
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    pcm, ref_rate, ref_text = _cpu_reference_clip()

    t = sokuji_native.tts_load(model_dir, family, cpu)
    try:
        t.set_voice(pcm, ref_rate, ref_text=ref_text)
        samples, out_rate = t.synth(text, language=language)
    finally:
        t.unload()

    assert out_rate == rate
    frames = int(samples.shape[0])
    assert 0.3 < frames / out_rate < 20.0
    assert float(np.max(np.abs(samples))) > 0.01


@needs_tts_index
def test_tts_index_tts2_without_a_voice_fails_cleanly():
    """index_tts2 cannot synthesize without a reference clip. The native layer must turn
    that into a NativeError rather than anything the sidecar has to guess at — this is the
    error tts_backend._VOICE_REQUIRED_FAMILIES exists to pre-empt."""
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    t = sokuji_native.tts_load(TTS_INDEX_DIR, "index_tts2", cpu)
    try:
        with pytest.raises(sokuji_native.NativeError, match="voice-ref|speaker"):
            t.synth("Hello from IndexTTS.", language="en")
    finally:
        t.unload()


# Batch 4 beside its rows (plan 2026-12-02-tts-batch4.md Task 6): what a saved voice and the speed control come to.
TTS_OUTETTS_DIR = os.environ.get("SK_TEST_TTS_OUTETTS_DIR")
TTS_ZIPVOICE_DIR = os.environ.get("SK_TEST_TTS_ZIPVOICE_DIR")
needs_tts_outetts = pytest.mark.skipif(not (HAVE_TREE and TTS_OUTETTS_DIR and TTS_SUPERTONIC_DIR),
                                       reason="needs a built tree, SK_TEST_TTS_OUTETTS_DIR and SK_TEST_TTS_SUPERTONIC_DIR")
needs_tts_zipvoice = pytest.mark.skipif(not (HAVE_TREE and TTS_ZIPVOICE_DIR),
                                        reason="needs a built tree and SK_TEST_TTS_ZIPVOICE_DIR")

# The app's longest voice clip: MAX_CLIP_SECONDS in src/lib/local-inference/native/nativeVoiceStores.ts. OuteTTS's own
# limit is twenty seconds too (AC/docs/models/outetts.md: "recommended about 10 s, maximum is twenty seconds").
MAX_CLIP_SECONDS = 20
LONG_CLIP_SENTENCES = [
    "The quick brown fox jumps over the lazy dog.",
    "We will meet at the station a little after nine tomorrow morning.",
    "Please bring the blue folder and the notes from last week.",
    "The weather should be clear, so we can walk to the museum.",
    "After lunch there is time to visit the old market by the river.",
    "If anything changes, send me a message before you leave home.",
    "I hope the trip is as good as the one we had in the spring.",
    "Thank you again for helping me plan all of this.",
]


def _cpu_long_reference_clip(seconds):
    """Supertonic M1 on the CPU reading LONG_CLIP_SENTENCES one by one, as many as fit in `seconds`, then silence up to
    exactly `seconds`: a clip of the app's full length and the transcript of what it says. Returns (pcm, rate, text)."""
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    ref = sokuji_native.tts_load(TTS_SUPERTONIC_DIR, "supertonic", cpu, mode=sokuji_native.TTS_MODE_OFFLINE)
    pieces, said, rate = [], [], 0
    try:
        ref.set_preset("M1")
        for sentence in LONG_CLIP_SENTENCES:
            pcm, rate = ref.synth(sentence, language="en")
            if pcm.ndim > 1:
                pcm = pcm.mean(axis=1)
            if sum(p.shape[0] for p in pieces) + pcm.shape[0] > seconds * rate:
                break
            pieces.append(pcm)
            said.append(sentence)
    finally:
        ref.unload()
    clip = np.concatenate(pieces)
    clip = np.concatenate([clip, np.zeros(seconds * rate - clip.shape[0], dtype=clip.dtype)])
    return np.ascontiguousarray(clip, dtype=np.float32), int(rate), " ".join(said)


@needs_tts_outetts
def test_outetts_clones_a_20_second_clip(monkeypatch):
    """The longest clip the app records, with its transcript: OuteTTS aligns the transcript to it word by word with its
    embedded forced aligner, which loads from the GGUF (outetts.forced_aligner_path unset, B4§2.2). A short sentence speaks
    on every seed, three random draws as production makes them: a clip this long slows the clone, and with audio.cpp's own
    budget (about 3.3 s of audio for a short sentence) a word that overran failed the request on 4 of 6 seeds, so the
    planner bounds it by the text (outetts_max_tokens, sk_tts_request.h)."""
    monkeypatch.delenv("SOKUJI_TTS_SEED", raising=False)
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    pcm, ref_rate, ref_text = _cpu_long_reference_clip(MAX_CLIP_SECONDS)
    assert pcm.shape[0] == MAX_CLIP_SECONDS * ref_rate
    assert len(ref_text.split()) > 40, f"the clip says too little to stand for a full one: {ref_text!r}"
    t = sokuji_native.tts_load(TTS_OUTETTS_DIR, "outetts", cpu)
    try:
        t.set_voice(pcm, ref_rate, ref_text=ref_text)
        for draw in range(3):
            samples, out_rate = t.synth("Hello from OuteTTS.", language="en")
            seconds, peak = samples.shape[0] / out_rate, float(np.max(np.abs(samples)))
            assert out_rate == 24000
            assert 0.3 < seconds < 15.0, f"draw {draw}: {seconds:.2f} s"
            assert peak > 0.05, f"draw {draw}: peak {peak:.3f}"
    finally:
        t.unload()


# The cards the app ships that clone from a clip: each speaks with the longest clip the app records (the OuteTTS round
# showed that a clip's length changes what a card does: a 3 s clip passed where a 20 s one failed 4 of 6 seeds).
LONG_CLIP_CARDS = [
    ("zipvoice", "SK_TEST_TTS_ZIPVOICE_DIR", "Hello from ZipVoice.", 24000),
    ("breeze_tts", "SK_TEST_TTS_BREEZE_DIR", "Hello from Breeze.", 24000),
    ("fish_audio", "SK_TEST_TTS_FISH_DIR", "Hello from Fish.", 44100),
]


@pytest.mark.parametrize("family,env_name,text,rate", LONG_CLIP_CARDS, ids=[row[0] for row in LONG_CLIP_CARDS])
def test_a_shipped_clip_card_clones_a_20_second_clip(monkeypatch, family, env_name, text, rate):
    """The longest clip the app records, with its transcript, then a short sentence on three random draws as production
    makes them (SOKUJI_TTS_SEED unset): each must speak, 0.3 to 15 s with a real peak."""
    model_dir = os.environ.get(env_name)
    if not (HAVE_TREE and model_dir and TTS_SUPERTONIC_DIR):
        pytest.skip(f"needs a built tree, {env_name} and SK_TEST_TTS_SUPERTONIC_DIR")
    monkeypatch.delenv("SOKUJI_TTS_SEED", raising=False)
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    pcm, ref_rate, ref_text = _cpu_long_reference_clip(MAX_CLIP_SECONDS)
    assert pcm.shape[0] == MAX_CLIP_SECONDS * ref_rate
    assert len(ref_text.split()) > 40, f"the clip says too little to stand for a full one: {ref_text!r}"
    t = sokuji_native.tts_load(model_dir, family, cpu)
    try:
        t.set_voice(pcm, ref_rate, ref_text=ref_text)
        for draw in range(3):
            samples, out_rate = t.synth(text, language="en")
            seconds, peak = samples.shape[0] / out_rate, float(np.max(np.abs(samples)))
            assert out_rate == rate
            assert 0.3 < seconds < 15.0, f"draw {draw}: {seconds:.2f} s"
            assert peak > 0.05, f"draw {draw}: peak {peak:.3f}"
    finally:
        t.unload()


@needs_tts_zipvoice
def test_zipvoice_speed(monkeypatch):
    """ZipVoice is the one batch-4 family that reads speed (B4§10.4): 1.5 speaks the same text, from the same seed, at
    least a fifth shorter than 1.0."""
    if not TTS_SUPERTONIC_DIR:
        pytest.skip("needs SK_TEST_TTS_SUPERTONIC_DIR for a reference clip")
    monkeypatch.setenv("SOKUJI_TTS_SEED", "0")
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    pcm, ref_rate, ref_text = _cpu_reference_clip()
    t = sokuji_native.tts_load(TTS_ZIPVOICE_DIR, "zipvoice", cpu)
    try:
        t.set_voice(pcm, ref_rate, ref_text=ref_text)
        text = "The train to the airport leaves in ten minutes."
        normal, rate = t.synth(text, language="en", speed=1.0)
        fast, fast_rate = t.synth(text, language="en", speed=1.5)
    finally:
        t.unload()
    assert rate == fast_rate == 24000
    assert fast.shape[0] <= 0.8 * normal.shape[0], f"1.0: {normal.shape[0] / rate:.2f} s, 1.5: {fast.shape[0] / rate:.2f} s"
    assert float(np.max(np.abs(fast))) > 0.05


@needs_tts_zipvoice
def test_zipvoice_refuses_a_kana_transcript():
    """ZipVoice reads Chinese characters and ASCII letters only and drops any other letter (B4§10.6), so a clip whose
    transcript has kana would be cloned from half its words: sk_tts_set_voice refuses it, naming the character."""
    sokuji_native.init()
    cpu = next(d for d in sokuji_native.devices() if d.kind == "cpu")
    clip = (0.1 * np.sin(2 * np.pi * 220 * np.arange(24000) / 24000)).astype(np.float32)
    t = sokuji_native.tts_load(TTS_ZIPVOICE_DIR, "zipvoice", cpu)
    try:
        with pytest.raises(sokuji_native.NativeError) as e:
            t.set_voice(clip, 24000, ref_text="こんにちは、世界")
        assert e.value.status == sokuji_native._ffi.SK_ERR_INVALID_ARGUMENT
        assert "zipvoice" in str(e.value) and "'こ' (U+3053)" in str(e.value), str(e.value)
        t.set_voice(clip, 24000, ref_text="你好 hello")   # Han characters and ASCII letters are what it reads
    finally:
        t.unload()


# --------------------------------------------------------------------------------------
# TTS on a real GPU device.
#
# Every TTS test above pins the CPU device on purpose (R19). This one is the opposite gate,
# and it exists because a green suite is not evidence a GPU lane works: the slice-4
# mac-arm64/metal lane shipped a wheel while three of the five families aborted the process
# on Metal, precisely because nothing here ever placed a TTS session on a Metal device
# (.superpowers/metal-tts-validation.md §1, .superpowers/metal-fix-experiments.md §1).
#
# Gating, four independent conditions so the test disappears where it cannot mean anything:
#   - SK_TEST_TTS_GPU=1 (opt-in: this loads models onto a GPU, which a plain dev run
#     of the binding tests should not do behind the developer's back);
#   - the case's own model dir — SK_TEST_TTS_<FAMILY>_DIR for the default rung, or
#     SK_TEST_TTS_<FAMILY>_BF16_DIR for the bf16 one (see GPU_TTS_BF16_ENV below), same
#     pattern as the CPU tests above — CI caches only supertonic and moss at the default
#     rung and no bf16 at all, so everything else simply skips there;
#   - devices() reporting a non-CPU device at all. The Linux/Windows CI runners are
#     headless with no Vulkan device, so they skip;
#   - the device not being a PARAVIRTUAL one. The mac-arm64 runner does report a Metal
#     device, but GitHub's arm64 macOS host is a VM whose GPU is "Apple Paravirtual
#     device" — it lacks has_simdgroup_reduction, so ggml refuses NORM/RMS_NORM/ARGMAX
#     and every family aborts there regardless of the code under test (ruling R36;
#     catalog.py's _TTS_TIER_OVERRIDES comment has the full reasoning). CI's Metal lane
#     therefore reports "skipped" here rather than a pass or a failure that would say
#     nothing about real Apple silicon; Metal is validated on real hardware (M4) instead,
#     and planner._tier_available refuses gpu-metal on that same description in production.
#
# One subprocess per case. A backend that lacks a kernel does not raise: ggml logs
# "unsupported op '<OP>'" and calls GGML_ABORT, i.e. SIGABRT of the whole process, so an
# in-process failure would take the pytest session with it and report nothing. The child
# registers NO log sink, exactly like the rest of this file — the abort line reaching its
# stderr is sk_common.cpp's warn/error fallback doing its job, and that fallback is the only
# reason the assertion below can name the missing op instead of an anonymous exit −6.
#
# The bar is deliberately model-free: non-empty audio of a sane duration. Intelligibility is
# the TTS->ASR loopback's job (sidecar/tests/test_tts_engine.py); pulling whisper in here
# would make a TTS backend gate depend on an ASR model being present too.

TTS_GPU = os.environ.get("SK_TEST_TTS_GPU") == "1"
GPU_TTS_TEXT = "The quick brown fox jumps over the lazy dog."
GPU_TTS_MIN_SECONDS = 0.5
GPU_TTS_MIN_PEAK = 0.01          # an all-zeros buffer of the right length must not pass

# family -> (env var name, model dir, preset or None, clones?, max seconds, text, language).
# supertonic and pocket_tts select a named preset; moss_tts_nano, voxcpm1, voxcpm2 and
# irodori_tts have a usable built-in voice; qwen3_tts (base checkpoint), omnivoice and
# index_tts2 are clone-only, so the child synthesizes its own reference clip with supertonic
# on the CPU device first and clones it with that clip's exact text (qwen3_tts and omnivoice
# additionally require that transcript; index_tts2 only needs the clip).
#
# text/language are per family because irodori_tts is Japanese-only and index_tts2 picks its
# <|lang|> prefix from the language; everything else uses the shared English sentence.
#
# The max-duration bar is 30s (a generous "did not run away" bound) except for
# moss_tts_nano, where 10s is a real signal: ruling R23 switched that family to sampled
# decode precisely because greedy argmax never reaches its end-of-content token and runs to
# audio.cpp's 300-frame / 24.000s max_new_frames cap. A ~24s clip for this one sentence is
# that cap's signature, so the tighter bound catches a backend on which the stop decision
# stops working — same threshold the CPU test above uses.
#
# The four 2026-09-03 families arrived cpu-only and earned their GPU tiers the same evening
# (catalog.py's _TTS_TIER_OVERRIDES, commit 2f2b28bc) through this very table: one fleet run
# per family per lane, one env var away, exactly as it was for the original five.
GPU_TTS_FAMILIES = {
    "supertonic": ("SK_TEST_TTS_SUPERTONIC_DIR", TTS_SUPERTONIC_DIR, "M1", False, 30.0, GPU_TTS_TEXT, "en"),
    "pocket_tts": ("SK_TEST_TTS_POCKET_DIR", TTS_POCKET_DIR, "alba", False, 30.0, GPU_TTS_TEXT, "en"),
    "moss_tts_nano": ("SK_TEST_TTS_MOSS_DIR", TTS_MOSS_DIR, None, False, 10.0, GPU_TTS_TEXT, "en"),
    "qwen3_tts": ("SK_TEST_TTS_QWEN3_DIR", TTS_QWEN3_DIR, None, True, 30.0, GPU_TTS_TEXT, "en"),
    "omnivoice": ("SK_TEST_TTS_OMNIVOICE_DIR", TTS_OMNIVOICE_DIR, None, True, 30.0, GPU_TTS_TEXT, "en"),
    "voxcpm1": ("SK_TEST_TTS_VOXCPM1_DIR", TTS_VOXCPM1_DIR, None, False, 30.0, GPU_TTS_TEXT, "en"),
    "voxcpm2": ("SK_TEST_TTS_VOXCPM2_DIR", TTS_VOXCPM2_DIR, None, False, 30.0, GPU_TTS_TEXT, "en"),
    "irodori_tts": ("SK_TEST_TTS_IRODORI_DIR", TTS_IRODORI_DIR, None, False, 30.0,
                    "こんにちは、世界。今日はいい天気ですね。", "ja"),
    "index_tts2": ("SK_TEST_TTS_INDEX_DIR", TTS_INDEX_DIR, None, True, 30.0, GPU_TTS_TEXT, "en"),
}

# The dirs above hold the DEFAULT rung — the catalog's `default_quant`, which is
# what every fleet validation so far loaded (q8_0 everywhere, f16 for supertonic).
# That is NOT what a GPU machine actually resolves: `_llamacpp_variant_row` picks
# the LARGEST quant that fits the device budget, so planner `auto` and the
# renderer's "recommended" rung on any real GPU box (CUDA_12GB/CUDA_24GB/
# APPLE_SILICON in sidecar/tests/test_characterization.py) is the BF16 one for
# every family that ships it. BF16 is a distinct tensor type with its own kernel
# coverage per backend, so a green q8_0 run says nothing about it — hence this
# second dimension, pointed at a parallel tree of BF16 checkpoints:
#
#   SK_TEST_TTS_<FAMILY>_BF16_DIR=<dir holding that family's *-bf16.gguf>
#
# Unset => that (family, bf16) case skips, exactly like the default rung's own
# dir does. supertonic has no entry at all: audio.cpp ships only F16 for it (its
# Q8_0/BF16 conversions are upstream-unresolved — see catalog.py's row comment),
# so its single rung is already the "default" case above and a bf16 case would be
# a permanently-skipping placeholder for a file that does not exist.
#
# voxcpm2 is here for the same reason the original four are: it ships voxcpm2-bf16.gguf, so
# on any GPU box with the budget for it that is the rung `_llamacpp_variant_row` actually
# resolves, and leaving it out reported a false "ships no bf16 rung" for the exact rung a
# user would run.
#
# voxcpm1, irodori_tts and index_tts2 have no entry, but only voxcpm1's absence means what
# this table says: audio.cpp ships ONE file for it. irodori_tts and index_tts2 DO ship a
# larger alt rung — an F16 one, not BF16 — which this bf16-shaped table cannot express. The
# `quant` parametrization is "default | bf16", so their f16 alts are simply not covered by
# this gate; covering them needs a per-family alt-rung dimension, not another entry here.
GPU_TTS_BF16_ENV = {
    "pocket_tts": "SK_TEST_TTS_POCKET_BF16_DIR",
    "moss_tts_nano": "SK_TEST_TTS_MOSS_BF16_DIR",
    "qwen3_tts": "SK_TEST_TTS_QWEN3_BF16_DIR",
    "omnivoice": "SK_TEST_TTS_OMNIVOICE_BF16_DIR",
    "voxcpm2": "SK_TEST_TTS_VOXCPM2_BF16_DIR",
}

_GPU_TTS_RUNNER = r'''
import json, os, sys, time

cfg = json.loads(os.environ["SK_GPU_TTS_CONFIG"])
sys.path.insert(0, cfg["native_python_dir"])
import numpy as np
import sokuji_native as s

s.init()
device = next(d for d in s.devices() if d.index == cfg["device_index"])

voice = None
if cfg["clones"]:
    # A clone reference has to be real speech (a sine wave is not one), so supertonic
    # makes one on the CPU device in this same process; its text is the ref_text, which
    # the clone-only families that demand a transcript require. The reference is always
    # the English sentence even when the family under test synthesizes another language.
    cpu = next(d for d in s.devices() if d.kind == "cpu")
    ref = s.tts_load(cfg["supertonic_dir"], "supertonic", cpu)
    try:
        ref.set_preset("M1")
        pcm, rate = ref.synth(cfg["ref_text"], language="en")
        if pcm.ndim > 1:
            pcm = pcm.mean(axis=1)
        voice = (np.ascontiguousarray(pcm, dtype=np.float32), int(rate))
    finally:
        ref.unload()

t0 = time.perf_counter()
model = s.tts_load(cfg["model_dir"], cfg["family"], device)
load_s = time.perf_counter() - t0
try:
    if cfg["preset"]:
        model.set_preset(cfg["preset"])
    if voice is not None:
        model.set_voice(voice[0], voice[1], ref_text=cfg["ref_text"])
    t0 = time.perf_counter()
    samples, rate = model.synth(cfg["text"], language=cfg["language"])
    synth_s = time.perf_counter() - t0
finally:
    model.unload()

frames = int(samples.shape[0])
print("SK_GPU_TTS_RESULT " + json.dumps({
    "device": f"{device.kind}/{device.name}",
    "frames": frames,
    "channels": int(samples.shape[1]) if samples.ndim > 1 else 1,
    "rate": int(rate),
    "seconds": round(frames / rate, 3) if rate else 0.0,
    "peak": float(np.max(np.abs(samples))) if frames else 0.0,
    "load_s": round(load_s, 3),
    "synth_s": round(synth_s, 3),
}))
'''


def _gpu_device():
    """The first non-CPU device, or None. `devices()` alone never touches a backend graph,
    so this is safe to call in the pytest process itself."""
    sokuji_native.init()
    return next((d for d in sokuji_native.devices() if d.kind != "cpu"), None)


@pytest.mark.parametrize("quant", ["default", "bf16"])
@pytest.mark.parametrize("family", sorted(GPU_TTS_FAMILIES))
def test_tts_synthesises_on_a_gpu_device(family, quant):
    env_name, model_dir, preset, clones, max_seconds, text, language = GPU_TTS_FAMILIES[family]
    # The broadest gate first, so a CPU/no-GPU run reports one reason per case rather than a
    # mix of "no bf16 rung" and "needs SK_TEST_TTS_GPU=1" for the same absent opt-in.
    if not (HAVE_TREE and TTS_GPU):
        pytest.skip("needs a built tree and SK_TEST_TTS_GPU=1")
    if quant == "bf16":
        env_name = GPU_TTS_BF16_ENV.get(family)
        if env_name is None:
            pytest.skip(f"{family} ships no bf16 rung (see GPU_TTS_BF16_ENV)")
        model_dir = os.environ.get(env_name)
    if not model_dir:
        pytest.skip(f"needs {env_name}")
    if clones and not TTS_SUPERTONIC_DIR:
        pytest.skip(f"{family} is clone-only and needs SK_TEST_TTS_SUPERTONIC_DIR for a reference clip")
    device = _gpu_device()
    if device is None:
        pytest.skip(f"no non-CPU device on this box: {sokuji_native.devices()}")
    if re.search(r"paravirtual", device.description, re.IGNORECASE):
        pytest.skip(
            "GitHub-hosted macOS VMs expose an Apple Paravirtual GPU without simdgroup "
            "reduction (NORM unsupported); Metal is validated on real hardware instead "
            "(see catalog)."
        )

    cfg = {
        "native_python_dir": str(pathlib.Path(sokuji_native.__file__).resolve().parents[1]),
        "device_index": device.index,
        "family": family,
        "model_dir": model_dir,
        "preset": preset,
        "clones": clones,
        "supertonic_dir": TTS_SUPERTONIC_DIR,
        "text": text,
        "language": language,
        "ref_text": GPU_TTS_TEXT,
    }
    env = dict(os.environ, SK_GPU_TTS_CONFIG=json.dumps(cfg))
    proc = subprocess.run([sys.executable, "-c", _GPU_TTS_RUNNER],
                          capture_output=True, text=True, timeout=1800, env=env)
    # A missing backend kernel aborts the child (SIGABRT); ggml prints the actual reason —
    # "unsupported op 'X'" or a GGML_ASSERT — to stderr well before the backtrace that
    # follows it, so a fixed-size tail alone can crop the one line that says what broke.
    # Surface that line up front, and widen the tail so the backtrace itself still fits.
    stderr_lines = (proc.stderr or "").strip().splitlines()
    abort_line = next(
        (l for l in stderr_lines if re.search(r"unsupported op|GGML_ASSERT|ggml_abort|error:", l)),
        None,
    )
    head = "\n".join(stderr_lines[:15])
    tail = "\n".join(stderr_lines[-80:])
    assert proc.returncode == 0, (
        f"{'abort: ' + abort_line + chr(10) if abort_line else ''}"
        f"{family} [{quant}] on {device.kind} device {device.index} "
        f"({device.name} — {device.description}) failed: exit {proc.returncode}"
        f"{' (SIGABRT — a missing backend kernel aborts the process)' if proc.returncode in (-6, 134) else ''}\n"
        f"--- stderr head (first 15) ---\n{head}\n"
        f"--- stderr tail (last 80) ---\n{tail}\n--- stdout ---\n{proc.stdout}")

    line = next((l for l in proc.stdout.splitlines() if l.startswith("SK_GPU_TTS_RESULT ")), None)
    assert line, (f"{family} [{quant}]: runner produced no result line\n"
                  f"--- stdout ---\n{proc.stdout}\n--- stderr tail ---\n{tail}")
    got = json.loads(line[len("SK_GPU_TTS_RESULT "):])
    print(f"  gpu-tts {family:14s} {quant:7s} {got['device']:16s} ({device.description})  "
          f"{got['seconds']:6.2f}s audio  "
          f"{got['load_s']:7.2f}s load  {got['synth_s']:7.2f}s synth  peak={got['peak']:.3f}")
    # The child resolves the device by index; make it prove it did not silently land on the
    # CPU one, or a "GPU" pass would mean nothing.
    assert not got["device"].startswith("cpu/"), got
    assert got["frames"] > 0 and got["rate"] > 0, got
    assert GPU_TTS_MIN_SECONDS <= got["seconds"] <= max_seconds, got
    # Silence of the right length is the failure mode a duration check cannot see: a backend
    # that runs every kernel and writes zeros passes everything above.
    assert got["peak"] > GPU_TTS_MIN_PEAK, got
