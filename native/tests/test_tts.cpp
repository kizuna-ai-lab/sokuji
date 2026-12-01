// sk_tts smoke: supertonic (streaming, presets, cancel-then-resume) and moss_tts_nano
// (offline, one-shot, voice clone). Needs two real model directories, each holding one
// .gguf (audio.cpp materializes the family's config/voice-style sidecars from the GGUF's
// own embedded metadata, so nothing else needs to live alongside it — see native/README.md):
// SK_TEST_TTS_SUPERTONIC_DIR, SK_TEST_TTS_MOSS_DIR. Without both the test SKIPS (exit 77,
// see tests/CMakeLists.txt) — the models are not vendored; CI downloads them
// (native-build.yml), developers export the variables. SK_TEST_TTS_QWEN3_DIR (optional) adds qwen3_tts: a zh clone
// that reaches the talker as zh.
#undef NDEBUG
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <string>
#include <vector>
#include "sokuji_native.h"

static const char *env_or_skip(const char *name) {
    const char *v = std::getenv(name);
    if (!v || !*v) { std::printf("test_tts: %s not set, skipping\n", name); std::exit(77); }
    return v;
}

struct Collected {
    std::vector<float> samples;
    int32_t rate = 0;
    int32_t channels = 0;
    int calls = 0;
    bool rate_consistent = true;
    bool channels_consistent = true;
};

static bool collect(const float *pcm, size_t n, int32_t rate, int32_t channels, void *user) {
    auto *c = static_cast<Collected *>(user);
    ++c->calls;
    if (c->rate != 0 && c->rate != rate) c->rate_consistent = false;
    if (c->channels != 0 && c->channels != channels) c->channels_consistent = false;
    c->rate = rate;
    c->channels = channels;
    if (pcm && n > 0) c->samples.insert(c->samples.end(), pcm, pcm + n);
    return true;
}

struct CancelCtl { int calls = 0; };
static bool cancel_after_first(const float *pcm, size_t n, int32_t rate, int32_t channels, void *user) {
    (void)pcm; (void)n; (void)rate; (void)channels;
    static_cast<CancelCtl *>(user)->calls++;
    return false;   // cancel on the very first chunk delivered
}

struct NameCollector { std::vector<std::string> names; };
static bool collect_name(const char *text, void *user) {
    if (text) static_cast<NameCollector *>(user)->names.emplace_back(text);
    return true;
}

// Streamed against offline audio of the same length: the first sample that is not within 1e-6 of its counterpart,
// a.size() when every one is. A NaN or an infinity on either side is a difference (a NaN compares false with anything,
// so it would otherwise pass).
static size_t first_difference(const std::vector<float> &a, const std::vector<float> &b) {
    for (size_t i = 0; i < a.size(); ++i)
        if (!std::isfinite(a[i]) || !std::isfinite(b[i]) || std::fabs(a[i] - b[i]) > 1e-6f) return i;
    return a.size();
}
// MOSS-TTS-Nano streams 48 kHz stereo audio as it makes it: more than one chunk, each at that rate and that channel count.
static bool moss_stream_shape(const Collected &c) {
    return c.calls >= 2 && c.rate == 48000 && c.channels == 2 && c.rate_consistent && c.channels_consistent && !c.samples.empty();
}
// The two checks above, on made-up audio (no model needed).
static int self_check() {
    const float nan = std::nanf(""), inf = std::numeric_limits<float>::infinity();
    if (first_difference({0.f, nan}, {0.f, 0.f}) != 1 || first_difference({0.f, 0.f}, {0.f, nan}) != 1 ||
        first_difference({inf}, {inf}) != 0 || first_difference({0.f, 0.5f}, {0.f, 0.5f}) != 2) {
        std::fprintf(stderr, "self-check: a NaN or an infinity on either side must count as a difference\n");
        return 1;
    }
    Collected c;
    const std::vector<float> mono(4, 0.1f), stereo(8, 0.1f);
    collect(mono.data(), mono.size(), 48000, 1, &c);
    collect(stereo.data(), stereo.size(), 48000, 2, &c);
    if (moss_stream_shape(c)) {
        std::fprintf(stderr, "self-check: a mono chunk before a stereo one must not pass as a stereo stream\n");
        return 1;
    }
    return 0;
}

int main(int argc, char **argv) {
    if (self_check()) return 1;
    const char *module_dir = argc > 1 ? argv[1] : ".";
    const char *supertonic_dir = env_or_skip("SK_TEST_TTS_SUPERTONIC_DIR");
    const char *moss_dir = env_or_skip("SK_TEST_TTS_MOSS_DIR");
    // This test compares syntheses for equality (streamed against offline, after a cancel against before), so it fixes
    // the seed every synthesis would otherwise draw at random (SOKUJI_TTS_SEED, native/README.md). Neither family here
    // reads 0 as "pick a random one". Set before any synthesis: the library reads it per request.
#if defined(_WIN32)
    _putenv_s("SOKUJI_TTS_SEED", "0");
#else
    setenv("SOKUJI_TTS_SEED", "0", 1);
#endif

    sk_init_options iopt = {};
    iopt.abi_version = SK_ABI_VERSION;
    iopt.n_threads = 4;
    iopt.module_dir = module_dir;
    if (sk_init(&iopt) != SK_OK) {
        std::fprintf(stderr, "sk_init failed: %s\n", sk_last_error());
        return 1;
    }

    // Explicit CPU device, exactly as test_asr.cpp / test_translate.cpp do: device == NULL
    // leaves audio.cpp's own default (BestAvailable), which on a GPU lane would run this
    // test on the GPU instead of pinning CPU like every other native test.
    sk_device devs[8];
    int n_devs = sk_devices(devs, 8);
    const sk_device *cpu = nullptr;
    for (int i = 0; i < n_devs; ++i) if (devs[i].kind == SK_DEVICE_CPU) cpu = &devs[i];
    if (!cpu) { std::fprintf(stderr, "no CPU device reported by sk_devices\n"); return 1; }

    // ---- supertonic: streaming, presets, cancel-then-resume ----
    sk_tts *st = nullptr;
    sk_tts_options st_opts = {};
    st_opts.family = "supertonic";
    if (sk_tts_load(supertonic_dir, cpu, &st_opts, &st) != SK_OK) {
        std::fprintf(stderr, "supertonic load failed: %s\n", sk_last_error());
        return 1;
    }

    sk_tts_caps st_caps = {};
    if (sk_tts_capabilities(st, &st_caps) != SK_OK) {
        std::fprintf(stderr, "supertonic capabilities failed: %s\n", sk_last_error());
        return 1;
    }
    if (!st_caps.streaming || st_caps.clones || st_caps.sample_rate != 44100) {
        std::fprintf(stderr, "supertonic caps unexpected: streaming=%d clones=%d rate=%d\n",
                      st_caps.streaming, st_caps.clones, st_caps.sample_rate);
        return 1;
    }

    NameCollector names;
    if (sk_tts_presets(st, collect_name, &names) != SK_OK) {
        std::fprintf(stderr, "supertonic presets failed: %s\n", sk_last_error());
        return 1;
    }
    bool has_m1 = false;
    for (auto &n : names.names) if (n == "M1") has_m1 = true;
    if (names.names.size() < 10 || !has_m1) {
        std::fprintf(stderr, "supertonic presets unexpected: %zu names, M1 present=%d\n",
                      names.names.size(), has_m1);
        return 1;
    }
    std::string preset_list;
    for (auto &n : names.names) { if (!preset_list.empty()) preset_list += ","; preset_list += n; }
    std::fprintf(stderr, "supertonic presets: [%s]\n", preset_list.c_str());

    // CQ-2: an unknown preset name is rejected against the cached (authoritative for
    // supertonic) list, not silently accepted and left to fail opaquely at synth time.
    sk_status bad_preset_rc = sk_tts_set_preset(st, "NO_SUCH");
    if (bad_preset_rc != SK_ERR_INVALID_ARGUMENT) {
        std::fprintf(stderr, "expected SK_ERR_INVALID_ARGUMENT for an unknown preset, got %d\n", bad_preset_rc);
        return 1;
    }

    if (sk_tts_set_preset(st, "M1") != SK_OK) {
        std::fprintf(stderr, "supertonic set_preset failed after a rejected preset: %s\n", sk_last_error());
        return 1;
    }

    // Supertonic's default English text-chunk budget is 300 codepoints
    // (supertonic/session.cpp:build_chunk_requests) and streaming yields one event per text
    // chunk (report §2) — a bare "Hello from the parity gate." (28 chars) is one chunk on its
    // own, so this text is long enough (two sentences, >300 chars total) to genuinely span
    // more than one streaming chunk under the family's own defaults.
    Collected st_out;
    sk_status st_rc = sk_tts_synth(st,
        "Hello from the parity gate. This sentence is intentionally long enough to span more than "
        "one streaming chunk, so the cancel-and-resume test can exercise a genuine multi-chunk pull "
        "loop end to end, matching the exact chunk boundaries audio.cpp itself produces for an "
        "ordinary paragraph of prose sent through this interface.",
        "en", 1.0f, collect, &st_out);
    if (st_rc != SK_OK) {
        std::fprintf(stderr, "supertonic synth failed: status=%d %s\n", st_rc, sk_last_error());
        return 1;
    }
    if (st_out.calls < 2 || st_out.samples.empty() || !st_out.rate_consistent || st_out.rate != 44100) {
        std::fprintf(stderr, "supertonic synth unexpected: calls=%d samples=%zu rate=%d consistent=%d\n",
                      st_out.calls, st_out.samples.size(), st_out.rate, st_out.rate_consistent);
        return 1;
    }
    std::fprintf(stderr, "supertonic synth: %d chunk(s), %zu samples, %d Hz\n",
                 st_out.calls, st_out.samples.size(), st_out.rate);

    CancelCtl cancel_ctl;
    sk_status cancel_rc = sk_tts_synth(st,
        "A longer sentence, long enough that a second streaming chunk would surely follow after the "
        "first one, is used here to make sure the callback returning false actually interrupts the "
        "pull loop before the remaining audio chunks are ever produced, rather than merely finishing "
        "a synthesis run that was always going to be a single chunk anyway.",
        "en", 1.0f, cancel_after_first, &cancel_ctl);
    if (cancel_rc != SK_ERR_CANCELLED) {
        std::fprintf(stderr, "expected SK_ERR_CANCELLED, got %d (%s)\n", cancel_rc, sk_last_error());
        return 1;
    }
    if (cancel_ctl.calls != 1) {
        std::fprintf(stderr, "expected exactly 1 chunk before cancel, got %d\n", cancel_ctl.calls);
        return 1;
    }

    Collected st_out2;
    sk_status resume_rc = sk_tts_synth(st, "Still working after a cancel.", "en", 1.0f, collect, &st_out2);
    if (resume_rc != SK_OK || st_out2.samples.empty()) {
        std::fprintf(stderr, "supertonic synth after cancel failed: status=%d %s\n", resume_rc, sk_last_error());
        return 1;
    }
    std::fprintf(stderr, "supertonic synth after cancel: %d chunk(s), %zu samples\n",
                 st_out2.calls, st_out2.samples.size());

    sk_tts_unload(st);

    // ---- supertonic with mode = offline (ABI 3, streaming design §5.3) ----
    sk_tts *st_off = nullptr;
    sk_tts_options st_off_opts = {};
    st_off_opts.family = "supertonic";
    st_off_opts.mode = SK_TTS_MODE_OFFLINE;
    if (sk_tts_load(supertonic_dir, cpu, &st_off_opts, &st_off) != SK_OK) {
        std::fprintf(stderr, "supertonic offline load failed: %s\n", sk_last_error());
        return 1;
    }
    sk_tts_caps st_off_caps = {};
    if (sk_tts_capabilities(st_off, &st_off_caps) != SK_OK || st_off_caps.streaming) {
        std::fprintf(stderr, "supertonic mode=offline caps unexpected: streaming=%d\n", st_off_caps.streaming);
        return 1;
    }
    if (sk_tts_set_preset(st_off, "M1") != SK_OK) {
        std::fprintf(stderr, "supertonic offline set_preset failed: %s\n", sk_last_error());
        return 1;
    }
    Collected st_off_out;
    sk_status st_off_rc = sk_tts_synth(st_off,
        "Hello from the parity gate. This sentence is intentionally long enough to span more than "
        "one streaming chunk, so the cancel-and-resume test can exercise a genuine multi-chunk pull "
        "loop end to end, matching the exact chunk boundaries audio.cpp itself produces for an "
        "ordinary paragraph of prose sent through this interface.",
        "en", 1.0f, collect, &st_off_out);
    if (st_off_rc != SK_OK || st_off_out.calls != 1 || st_off_out.rate != 44100 || st_off_out.samples.empty()) {
        std::fprintf(stderr, "supertonic offline synth unexpected: status=%d calls=%d rate=%d samples=%zu %s\n",
                     st_off_rc, st_off_out.calls, st_off_out.rate, st_off_out.samples.size(), sk_last_error());
        return 1;
    }
    std::fprintf(stderr, "supertonic mode=offline: 1 callback, %zu samples\n", st_off_out.samples.size());
    // A short English clip with its transcript, for the Qwen3 section below (Qwen3-TTS Base clones only).
    const char *kClipText = "The train leaves in ten minutes.";
    Collected clip;
    if (sk_tts_synth(st_off, kClipText, "en", 1.0f, collect, &clip) != SK_OK || clip.samples.empty() || clip.channels != 1) {
        std::fprintf(stderr, "supertonic reference clip failed: %s\n", sk_last_error());
        return 1;
    }
    // The pull path streams the same audio offline makes (streaming design §5.1; guards the rewrite).
    if (st_off_out.samples.size() != st_out.samples.size()) {
        std::fprintf(stderr, "supertonic streamed %zu samples, offline %zu\n", st_out.samples.size(), st_off_out.samples.size());
        return 1;
    }
    if (const size_t i = first_difference(st_out.samples, st_off_out.samples); i != st_out.samples.size()) {
        std::fprintf(stderr, "supertonic streamed sample %zu differs from offline (%g against %g)\n", i, st_out.samples[i],
                     st_off_out.samples[i]);
        return 1;
    }
    sk_tts_unload(st_off);

    sk_tts *st_bad = nullptr;
    sk_tts_options st_bad_opts = {};
    st_bad_opts.family = "supertonic";
    st_bad_opts.mode = 3;
    if (sk_tts_load(supertonic_dir, cpu, &st_bad_opts, &st_bad) != SK_ERR_INVALID_ARGUMENT || st_bad) {
        std::fprintf(stderr, "supertonic mode=3 was not refused: %s\n", sk_last_error());
        return 1;
    }

    // ---- moss_tts_nano: its default is streaming (streaming design §5.2), frames as they are made (§5.1) ----
    {
        const char *kMossText = "Hello from MOSS. This sentence streams in frames.";
        sk_tts *moss_stream = nullptr;
        sk_tts_options moss_stream_opts = {};
        moss_stream_opts.family = "moss_tts_nano";
        if (sk_tts_load(moss_dir, cpu, &moss_stream_opts, &moss_stream) != SK_OK) {
            std::fprintf(stderr, "moss default-mode load failed: %s\n", sk_last_error());
            return 1;
        }
        sk_tts_caps moss_stream_caps = {};
        if (sk_tts_capabilities(moss_stream, &moss_stream_caps) != SK_OK || !moss_stream_caps.streaming) {
            std::fprintf(stderr, "moss default mode does not stream: streaming=%d\n", moss_stream_caps.streaming);
            return 1;
        }
        Collected ms1;
        if (sk_tts_synth(moss_stream, kMossText, "en", 1.0f, collect, &ms1) != SK_OK || !moss_stream_shape(ms1)) {
            std::fprintf(stderr, "moss streaming unexpected: calls=%d rate=%d channels=%d rate consistent=%d channels consistent=%d samples=%zu %s\n",
                         ms1.calls, ms1.rate, ms1.channels, ms1.rate_consistent, ms1.channels_consistent, ms1.samples.size(), sk_last_error());
            return 1;
        }
        // Same length as offline (within 10 %): a push session also pulled would deliver every chunk twice.
        sk_tts *moss_once = nullptr;
        sk_tts_options moss_once_opts = {};
        moss_once_opts.family = "moss_tts_nano";
        moss_once_opts.mode = SK_TTS_MODE_OFFLINE;
        Collected mo;
        if (sk_tts_load(moss_dir, cpu, &moss_once_opts, &moss_once) != SK_OK ||
            sk_tts_synth(moss_once, kMossText, "en", 1.0f, collect, &mo) != SK_OK || mo.samples.empty()) {
            std::fprintf(stderr, "moss offline reference failed: %s\n", sk_last_error());
            return 1;
        }
        sk_tts_unload(moss_once);
        const double ratio = double(ms1.samples.size()) / double(mo.samples.size());
        if (ratio < 0.9 || ratio > 1.1) {
            std::fprintf(stderr, "moss streamed %zu samples vs offline %zu (ratio %.3f)\n", ms1.samples.size(), mo.samples.size(), ratio);
            return 1;
        }
        // A fresh handle's first run differs from every later one, offline too (moss_tts_nano warms some state on its
        // first request; runs 2, 3, ... are identical): the reference for "starts clean after a cancel" is a later run.
        Collected ms1b;
        if (sk_tts_synth(moss_stream, kMossText, "en", 1.0f, collect, &ms1b) != SK_OK || ms1b.samples.empty()) {
            std::fprintf(stderr, "moss second streamed run failed: %s\n", sk_last_error());
            return 1;
        }
        CancelCtl mc;
        const sk_status mc_rc = sk_tts_synth(moss_stream, kMossText, "en", 1.0f, cancel_after_first, &mc);
        if (mc_rc != SK_ERR_CANCELLED || mc.calls != 1) {
            std::fprintf(stderr, "moss cancel: status=%d calls=%d (%s)\n", mc_rc, mc.calls, sk_last_error());
            return 1;
        }
        // After a cancel the next request starts clean: the same audio as the uncancelled run before it.
        Collected ms2;
        if (sk_tts_synth(moss_stream, kMossText, "en", 1.0f, collect, &ms2) != SK_OK || ms2.samples != ms1b.samples) {
            std::fprintf(stderr, "moss after cancel: %zu samples vs %zu, equal=%d (%s)\n", ms2.samples.size(),
                         ms1b.samples.size(), ms2.samples == ms1b.samples, sk_last_error());
            return 1;
        }
        std::fprintf(stderr, "moss streaming: %d chunk(s), %zu samples; offline %zu; cancel then resume equal\n",
                     ms1.calls, ms1.samples.size(), mo.samples.size());
        sk_tts_unload(moss_stream);
    }

    // ---- moss_tts_nano with mode = offline: one-shot, voice clone ----
    sk_tts *moss = nullptr;
    sk_tts_options moss_opts = {};
    moss_opts.family = "moss_tts_nano";
    moss_opts.mode = SK_TTS_MODE_OFFLINE;
    if (sk_tts_load(moss_dir, cpu, &moss_opts, &moss) != SK_OK) {
        std::fprintf(stderr, "moss load failed: %s\n", sk_last_error());
        return 1;
    }

    sk_tts_caps moss_caps = {};
    if (sk_tts_capabilities(moss, &moss_caps) != SK_OK) {
        std::fprintf(stderr, "moss capabilities failed: %s\n", sk_last_error());
        return 1;
    }
    if (moss_caps.streaming || !moss_caps.clones) {
        std::fprintf(stderr, "moss caps unexpected: streaming=%d clones=%d\n", moss_caps.streaming, moss_caps.clones);
        return 1;
    }

    Collected moss_out;
    sk_status moss_rc = sk_tts_synth(moss, "Hello from MOSS.", nullptr, 1.0f, collect, &moss_out);
    if (moss_rc != SK_OK) {
        std::fprintf(stderr, "moss synth failed: status=%d %s\n", moss_rc, sk_last_error());
        return 1;
    }
    if (moss_out.calls != 1 || moss_out.rate != 48000 || moss_out.samples.empty()) {
        std::fprintf(stderr, "moss synth unexpected: calls=%d rate=%d samples=%zu\n",
                      moss_out.calls, moss_out.rate, moss_out.samples.size());
        return 1;
    }
    // Ruling R23 (.superpowers/moss-eoc-verdict.md): moss_tts_nano now samples instead of
    // arg-maxing its stop decision, so a short utterance normally reaches real
    // end-of-content in a few seconds (measured: 2.6-3.7s) instead of running to audio.cpp's
    // max_new_frames cap the way greedy decode does on this checkpoint (every prompt, every
    // time). Ruling R39 (2026-09-02): the sampled path is deterministic per build (seed 0)
    // but NOT across builds — a different compiler/libm shifts the logits by ULPs and the
    // sample stream diverges, so any ONE prompt can still hit this guard's own 10s threshold
    // on some build (the ubuntu-22.04-arm/gcc-11 lane did on the clone prompt, at exactly
    // 10.000s, while its supertonic output had identical sample counts to gcc-13's — no
    // bit-level comparison was made). A greedy regression trips BOTH prompts; sampling
    // variance trips at most one. So: one tripped prompt is a warning, two is the failure.
    if (moss_out.channels <= 0 || moss_out.rate <= 0) {
        std::fprintf(stderr, "moss synth reported invalid layout: channels=%d rate=%d\n",
                     moss_out.channels, moss_out.rate);
        return 1;
    }
    const double moss_duration_s =
        static_cast<double>(moss_out.samples.size()) / moss_out.channels / moss_out.rate;
    const bool moss_capped = moss_duration_s >= 10.0;
    if (moss_capped) {
        std::fprintf(stderr, "WARNING: moss synth hit the cap: duration=%.3fs "
                             "(R23 sampling variance on this build?)\n", moss_duration_s);
    }
    std::fprintf(stderr, "moss synth: %d call(s), %zu samples, %d Hz (%.3fs)\n",
                 moss_out.calls, moss_out.samples.size(), moss_out.rate, moss_duration_s);

    // 1-second 440Hz sine, 24kHz mono — the brief's clone reference clip.
    // MSVC's <cmath> has no M_PI without _USE_MATH_DEFINES; spell the constant out.
    constexpr double kPi = 3.14159265358979323846;
    std::vector<float> ref(24000);
    for (size_t i = 0; i < ref.size(); ++i)
        ref[i] = static_cast<float>(std::sin(2.0 * kPi * 440.0 * static_cast<double>(i) / 24000.0));
    if (sk_tts_set_voice(moss, ref.data(), ref.size(), 24000, "test") != SK_OK) {
        std::fprintf(stderr, "moss set_voice failed: %s\n", sk_last_error());
        return 1;
    }

    Collected moss_out2;
    sk_status moss_rc2 = sk_tts_synth(moss, "Hello again.", nullptr, 1.0f, collect, &moss_out2);
    if (moss_rc2 != SK_OK) {
        std::fprintf(stderr, "moss clone synth failed: status=%d %s\n", moss_rc2, sk_last_error());
        return 1;
    }
    if (moss_out2.calls != 1 || moss_out2.samples.empty()) {
        std::fprintf(stderr, "moss clone synth unexpected: calls=%d samples=%zu\n",
                      moss_out2.calls, moss_out2.samples.size());
        return 1;
    }
    // Second half of the R23/R39 guard: the clone prompt (a synthetic sine reference, so a
    // degenerate voice prompt) is the one most likely to run away under sampling variance.
    if (moss_out2.channels <= 0 || moss_out2.rate <= 0) {
        std::fprintf(stderr, "moss clone synth reported invalid layout: channels=%d rate=%d\n",
                     moss_out2.channels, moss_out2.rate);
        return 1;
    }
    const double moss_clone_duration_s =
        static_cast<double>(moss_out2.samples.size()) / moss_out2.channels / moss_out2.rate;
    const bool moss_clone_capped = moss_clone_duration_s >= 10.0;
    if (moss_clone_capped) {
        std::fprintf(stderr, "WARNING: moss clone synth hit the cap: duration=%.3fs "
                             "(R23 sampling variance on this build?)\n", moss_clone_duration_s);
    }
    std::fprintf(stderr, "moss clone synth: %d call(s), %zu samples, %d Hz (%.3fs)\n",
                 moss_out2.calls, moss_out2.samples.size(), moss_out2.rate, moss_clone_duration_s);
    if (moss_capped && moss_clone_capped) {
        std::fprintf(stderr, "moss ran away on BOTH prompts (%.3fs / %.3fs, want <10s): "
                             "greedy regression? (R23 sample_decode must stay on for moss_tts_nano)\n",
                     moss_duration_s, moss_clone_duration_s);
        return 1;
    }

    sk_tts_unload(moss);

    // ---- qwen3_tts (when SK_TEST_TTS_QWEN3_DIR is set): the target language reaches the talker ----
    // audio.cpp maps zh, en, ja, ko, de, fr, ru, pt, es and it to the talker's own language names and throws for any other
    // name; sk_tts sends those codes and "auto" for every other language (sk_tts_request.cpp). A real zh synth loads and
    // speaks, and differs from the same request in a language the talker does not know (th, sent as "auto"), which two
    // identical requests do not (the seed is fixed above): until native 1.5.1 every language was sent as "auto".
    if (const char *qwen3_dir = std::getenv("SK_TEST_TTS_QWEN3_DIR"); qwen3_dir && *qwen3_dir) {
        sk_tts *q = nullptr;
        sk_tts_options q_opts = {};
        q_opts.family = "qwen3_tts";
        q_opts.mode = SK_TTS_MODE_OFFLINE;
        if (sk_tts_load(qwen3_dir, cpu, &q_opts, &q) != SK_OK) {
            std::fprintf(stderr, "qwen3 load failed: %s\n", sk_last_error());
            return 1;
        }
        if (sk_tts_set_voice(q, clip.samples.data(), clip.samples.size(), clip.rate, kClipText) != SK_OK) {
            std::fprintf(stderr, "qwen3 set_voice failed: %s\n", sk_last_error());
            return 1;
        }
        const char *kQwenText = "你好。";
        // A longer request first, so the three compared below run on the same warmed state (the talker's cache keeps the
        // largest size a request needed, which changes the numerics of a later one).
        Collected warm, auto_a, auto_b, zh;
        const struct { const char *text; const char *language; Collected *out; } runs[] = {
            {"你好，今天的天气很好，我们一起去公园散步吧。", "zh", &warm},
            {kQwenText, "th", &auto_a}, {kQwenText, "th", &auto_b}, {kQwenText, "zh", &zh}};
        for (const auto &r : runs) {
            const sk_status rc = sk_tts_synth(q, r.text, r.language, 1.0f, collect, r.out);
            if (rc != SK_OK || r.out->calls != 1 || r.out->rate != 24000 || r.out->samples.empty()) {
                std::fprintf(stderr, "qwen3 %s synth: status=%d calls=%d rate=%d samples=%zu %s\n", r.language, rc, r.out->calls,
                             r.out->rate, r.out->samples.size(), sk_last_error());
                return 1;
            }
        }
        if (auto_a.samples != auto_b.samples) {
            std::fprintf(stderr, "qwen3: two identical requests differ (%zu vs %zu samples), so the language cannot be compared\n",
                         auto_a.samples.size(), auto_b.samples.size());
            return 1;
        }
        if (zh.samples == auto_b.samples) {
            std::fprintf(stderr, "qwen3: the zh request is the auto one (%zu samples): the language did not reach the talker\n",
                         zh.samples.size());
            return 1;
        }
        std::fprintf(stderr, "qwen3 zh: %zu samples (%.2fs); auto: %zu samples\n", zh.samples.size(),
                     static_cast<double>(zh.samples.size()) / zh.rate, auto_b.samples.size());
        sk_tts_unload(q);
    } else {
        std::fprintf(stderr, "test_tts: SK_TEST_TTS_QWEN3_DIR not set, the Qwen3 language section is skipped\n");
    }

    std::puts("test_tts ok");
    return 0;
}
