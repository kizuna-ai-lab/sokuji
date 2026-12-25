/* One forward pass of one family with the recorder armed. Requires: sk_record_register_device()
 * called BEFORE sk_init, sk_init done, `devs`/`n` from sk_devices(). Writes the .ops file. */
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <set>
#include <string>
#include <vector>
#include "sokuji_native.h"
#include "sk_tts_request.h"
#include "gguf.h"
#include "ggml.h"

static const char *const RUNG_OPS[] = {"MUL_MAT", "MUL_MAT_ID", "GET_ROWS"};

static std::string find_gguf(const std::string &path) {     // a directory → its single .gguf; a file → itself
    if (path.size() > 5 && path.compare(path.size() - 5, 5, ".gguf") == 0) return path;
    for (const auto &e : std::filesystem::directory_iterator(path))
        if (e.path().extension() == ".gguf") return e.path().string();
    return "";
}

static bool ignore_text(const char *, void *) { return true; }
static bool ignore_audio(const float *, size_t, int32_t, int32_t, void *) { return true; }
struct Clip { std::vector<float> pcm; int32_t rate = 0; };
static bool grab_audio(const float *pcm, size_t n, int32_t rate, int32_t, void *user) {
    auto *c = static_cast<Clip *>(user); c->pcm.insert(c->pcm.end(), pcm, pcm + n); c->rate = rate; return true;
}

/* F2: the device a TTS recording must be taken on — the first non-CPU device when the build has
 * one. audio.cpp branches its graph construction on host-vs-device (uses_host_graph_plan /
 * is_host_backend: f16 conv kernels and bf16→f16 casts on host, f32 on a device), so a
 * CPU-recorded tts file describes a graph no GPU is ever asked and must never be shipped. */
static const sk_device *tts_record_device(const sk_device *devs, int n) {
    for (int i = 0; i < n; ++i) if (devs[i].kind != SK_DEVICE_CPU && std::strcmp(devs[i].name, "SKREC0") != 0) return &devs[i];
    return nullptr;
}
static const char *device_kind_name(const sk_device *d) {
    if (!d) return "cpu";
    switch (d->kind) {
        case SK_DEVICE_VULKAN: return "vulkan";
        case SK_DEVICE_METAL:  return "metal";
        case SK_DEVICE_CPU:    return "cpu";
        default:               return "gpu";
    }
}

/* A recording's shapes follow what the model generates (how many frames, how many text chunks), so every synthesis a
 * recording makes uses the seed the shipped recordings were taken with; production draws a random one per synthesis
 * (SOKUJI_TTS_SEED, native/README.md). That is 0, or 1 for the S3Gen families, which read 0 as "pick a random one" —
 * the bench's cell_seed (tests/bench/tts_bench.py). The reference clip is supertonic's: 0. */
static void fix_recording_seed(const std::string &family) {
    const char *seed = family == "chatterbox" || family == "kitten_tts2" || family == "chatterbox_turbo" ? "1" : "0";
#if defined(_WIN32)
    _putenv_s("SOKUJI_TTS_SEED", seed);
#else
    setenv("SOKUJI_TTS_SEED", seed, 1);
#endif
}

/* A real speech clip for the clone-only families: supertonic preset M1, made BEFORE recording
 * starts so its nodes never leak into the other family's file. Synthesised on the same device
 * the family will be recorded on. */
static Clip reference_clip(const sk_device *cpu, const std::string &supertonic_dir) {
    Clip c;
    sk_tts_options o{"supertonic", nullptr};
    sk_tts *m = nullptr;
    if (sk_tts_load(supertonic_dir.c_str(), cpu, &o, &m) != SK_OK) return c;
    sk_tts_set_preset(m, "M1");
    sk_tts_synth(m, "The quick brown fox jumps over the lazy dog.", "en", 1.0f, grab_audio, &c);
    sk_tts_unload(m);
    return c;
}

/* Each card's device verdict comes from the graph of the mode it runs, never the union of both modes (streaming
 * ledger, Task 5 ruling: voxcpm's offline graph is refused on Vulkan while its streaming graph runs). A speech family's
 * recording is its default mode's graph, keyed by audio.cpp's family (tts-<family>.ops). A streaming family that some
 * card loads offline (the app catalog's per-card `streaming: false`, design §5.6a) also ships its offline graph, keyed
 * "<family>.offline" (tts-<family>.offline.ops): the key the app's recordingFamily() names for exactly those cards.
 * Recorded with tts_mode SK_TTS_MODE_OFFLINE; test_ops_coverage's CASES list which checkpoints those are. */
static const char *const OFFLINE_RECORDING = ".offline";
static std::string recording_key(const std::string &stage, const std::string &family, int32_t tts_mode) {
    const sk::tts::FamilyInfo *fi = stage == "tts" ? sk::tts::find_family(family) : nullptr;
    if (!fi) return family;
    return std::string(fi->engine_family) + (fi->streaming && tts_mode == SK_TTS_MODE_OFFLINE ? OFFLINE_RECORDING : "");
}

/* Returns the node count written (0 = nothing recorded — treat as a failure). tts_mode: SK_TTS_MODE_DEFAULT records the
 * family's default mode; SK_TTS_MODE_OFFLINE a streaming family's offline graph (recording_key). */
static int record_family(const std::string &stage, const std::string &family, const std::string &model,
                         const sk_device *dev, const std::string &out_path, int32_t flash_attn,
                         const std::string &supertonic_dir, int32_t tts_mode = SK_TTS_MODE_DEFAULT) {
    const std::string gguf = find_gguf(model);
    /* `# dtypes-in-file`: every tensor dtype of every GGUF the rung loads — the model file and the GGUFs beside it
     * (lfm3's mmproj holds the f16 its backbone lacks; zonos3's codec) — a dtype no multi-row tensor in any of them
     * holds tagged ":vector": the set accel.weight_dtypes sends, so the sweeps ask what the app asks. A recognizer or
     * translator is one file. */
    std::vector<std::string> names, dtypes_v; std::set<std::string> dtypes, matrix;
    std::vector<std::string> files{gguf};
    if (stage == "tts") {   // a speech rung's directory holds exactly its files; asr/translate GGUFs share the cache root
        std::error_code ec;
        for (const auto &e : std::filesystem::directory_iterator(std::filesystem::path(gguf).parent_path(), ec))
            if (e.path().extension() == ".gguf" && e.path().string() != gguf) files.push_back(e.path().string());
        std::sort(files.begin() + 1, files.end());
    }
    for (const std::string &file : files) {
        ggml_context *meta = nullptr;
        gguf_init_params ip = { /*no_alloc*/ true, /*ctx*/ &meta };
        gguf_context *g = gguf_init_from_file(file.c_str(), ip);
        if (!g) { std::fprintf(stderr, "record_family: cannot read %s\n", file.c_str()); return 0; }
        for (int64_t i = 0; i < gguf_get_n_tensors(g); ++i) {
            const char *name = gguf_get_tensor_name(g, i);
            names.push_back(name);    // a companion's weights are rung weights too (lfm3's mmproj is Q8_0 or F16 by rung)
            const char *ty = ggml_type_name(gguf_get_tensor_type(g, i));
            dtypes.insert(ty);
            const ggml_tensor *t = ggml_get_tensor(meta, name);
            if (t && (t->ne[1] > 1 || t->ne[2] > 1 || t->ne[3] > 1)) matrix.insert(ty);
        }
        gguf_free(g);
        ggml_free(meta);
    }
    for (const auto &t : dtypes) dtypes_v.push_back(matrix.count(t) ? t : t + ":vector");
    std::vector<const char *> name_ptrs; for (auto &s : names) name_ptrs.push_back(s.c_str());
    std::vector<const char *> dtype_ptrs; for (auto &s : dtypes_v) dtype_ptrs.push_back(s.c_str());

    /* A speech family string may name one checkpoint of an audio.cpp family (m5_tts_voiceclone): the
     * recording is keyed by audio.cpp's family, the graph the catalog's graphFamily names (its offline graph by
     * "<family>.offline", recording_key). */
    const sk::tts::FamilyInfo *fi = stage == "tts" ? sk::tts::find_family(family) : nullptr;
    const std::string key = recording_key(stage, family, tts_mode);
    Clip ref;
    const bool needs_voice = family == "qwen3_tts" || family == "omnivoice" || family == "index_tts2" ||
                             family == "reverb" || family == "irodori_tts_v5" || (fi && fi->voice_required);
    if (needs_voice) {
        fix_recording_seed("supertonic");
        ref = reference_clip(dev, supertonic_dir);
        // An empty clip would quietly degrade a clone-only family to a no-voice run: index_tts2
        // accepts a missing voice, so it would record a graph with none of the clone-path nodes
        // and the diff against the shipped recording would read as an engine regression. Fail
        // the recording instead.
        if (ref.pcm.empty()) { std::fprintf(stderr, "record_family: reference clip failed for %s\n", family.c_str()); return 0; }
    }

    sk_record_begin(name_ptrs.data(), (int32_t)name_ptrs.size(), RUNG_OPS, 3);
    if (stage == "tts") {
        fix_recording_seed(family);
        // A sanoTTS voice is loaded with its own language (sk_tts_request.cpp): heart-nano English, the piperlite voice German.
        const char *load_language = family == "pocket_tts" ? "english" : family == "sanotts_nano" ? "en"
                                  : family == "sanotts_piperlite" ? "de" : nullptr;
        // A family that speaks one language other than English is recorded in it (sk_tts_request.cpp refuses the rest).
        const bool danish = family == "plapre", japanese = family == "lfm2_audio_ja" || family == "irodori_tts_v5",
                   russian = family == "gigaedge_tts", german = family == "sanotts_piperlite";
        const char *text = danish ? "Den hurtige brune r\xC3\xA6v springer over den dovne hund."
                         : japanese ? "\xE4\xBB\x8A\xE6\x97\xA5\xE3\x81\xAF\xE3\x81\x84\xE3\x81\x84\xE5\xA4\xA9\xE6\xB0\x97\xE3\x81\xA7\xE3\x81\x99\xE3\x81\xAD\xE3\x80\x82"
                         : russian ? "\xD0\xA1\xD0\xB5\xD0\xB3\xD0\xBE\xD0\xB4\xD0\xBD\xD1\x8F \xD1\x85\xD0\xBE\xD1\x80\xD0\xBE\xD1\x88\xD0\xB0\xD1\x8F \xD0\xBF\xD0\xBE\xD0\xB3\xD0\xBE\xD0\xB4\xD0\xB0."
                         : german ? "Der schnelle braune Fuchs springt \xC3\xBC" "ber den faulen Hund."
                         : "The quick brown fox jumps over the lazy dog.";
        const char *lang = danish ? "da" : japanese ? "ja" : russian ? "ru" : german ? "de" : "en";
        // One load + synth + unload in a mode; false (and nothing recorded for the family) on any failure.
        auto speak = [&](int32_t mode) {
            sk_tts_options o{family.c_str(), load_language, mode};
            sk_tts *m = nullptr;
            if (sk_tts_load(model.c_str(), dev, &o, &m) != SK_OK) { std::fprintf(stderr, "tts load (mode %d): %s\n", mode, sk_last_error()); return false; }
            if (needs_voice && !ref.pcm.empty()) sk_tts_set_voice(m, ref.pcm.data(), ref.pcm.size(), ref.rate, "The quick brown fox jumps over the lazy dog.");
            if (family == "pocket_tts") sk_tts_set_preset(m, "alba");
            // A failed synth records nothing: fail the recording rather than write an empty one (plapre did, refusing "en").
            const bool spoke = sk_tts_synth(m, text, lang, 1.0f, ignore_audio, nullptr) == SK_OK;
            if (!spoke) std::fprintf(stderr, "tts synth (mode %d): %s\n", mode, sk_last_error());
            sk_tts_unload(m);
            return spoke;
        };
        // The recording is the graph a card runs: by default the family's default mode, streaming for every family whose
        // spec streams (sk_tts_request.cpp kFamilies), offline for the rest; with tts_mode SK_TTS_MODE_OFFLINE a streaming
        // family's offline graph, which ships as its own file (recording_key) for the cards the app loads offline. Not the
        // union of both: voxcpm1/voxcpm2's offline graph decodes a whole utterance at once (REPEAT nodes of 176640 rows)
        // that Vulkan refuses, so a union would refuse their device tier for the streaming graph they actually run
        // (streaming ledger, Task 5 ruling).
        const int32_t mode = tts_mode != SK_TTS_MODE_DEFAULT ? tts_mode : fi && fi->streaming ? SK_TTS_MODE_STREAMING : SK_TTS_MODE_OFFLINE;
        if (!speak(mode)) return 0;
    } else if (stage == "asr") {
        sk_asr_model *m = nullptr;
        if (sk_asr_load(gguf.c_str(), dev, &m) != SK_OK) { std::fprintf(stderr, "asr load: %s\n", sk_last_error()); return 0; }
        std::vector<float> audio(16000 * 3);
        for (size_t i = 0; i < audio.size(); ++i) audio[i] = 0.1f * std::sin(2 * 3.14159f * 440 * i / 16000.f);
        sk_asr_run(m, audio.data(), audio.size(), "en", ignore_text, nullptr);
        sk_asr_unload(m);
    } else {
        sk_translate_options to{0, flash_attn};
        sk_translate *m = nullptr;
        if (sk_translate_load(gguf.c_str(), dev, &to, &m) != SK_OK) { std::fprintf(stderr, "translate load: %s\n", sk_last_error()); return 0; }
        sk_gen_options gen{16, nullptr};
        sk_translate_complete(m, "Translate to French: Hello, world.", &gen, ignore_text, nullptr);
        sk_translate_unload(m);
    }
    const int count = sk_record_node_count();
    /* The exit code is the regeneration procedure's only automated signal, so a file that did
     * not reach the disk has to read as a failure — not as `count` nodes recorded. */
    if (sk_record_end_to_file(out_path.c_str(), stage.c_str(), key.c_str(),
                              std::filesystem::path(gguf).filename().string().c_str(),
                              device_kind_name(dev),
                              dtype_ptrs.data(), (int32_t)dtype_ptrs.size()) != SK_OK) {
        std::fprintf(stderr, "record_family: %s\n", sk_last_error());
        return 0;
    }
    return count;
}
