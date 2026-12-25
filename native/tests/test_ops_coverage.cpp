/* The shipped op recordings equal what the engines do TODAY: re-record every family whose
 * model is present and diff. rc 77 only when no model at all is present; otherwise each
 * present family is asserted and each absent one prints SKIPPED. Runs against the
 * SK_RECORD_OPS build (build/record), never the shipping one. The recording device is
 * registered ONCE before the single sk_init (first call wins). */
#undef NDEBUG
#include <algorithm>
#include <cassert>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <set>
#include <sstream>
#include <string>
#include <system_error>
#include <vector>
#if defined(_WIN32)
#include <process.h>
#else
#include <unistd.h>
#endif
#include "record_common.h"
#include "sk_ops.h"

/* Fix round 1: scratch files carry the pid so two concurrent test_ops_coverage runs on the
 * same host (e.g. two build/record-configured ctest invocations) never interleave writes to
 * the same path — a race that would otherwise look like a real op-graph regression. */
static long sk_getpid() {
#if defined(_WIN32)
    return _getpid();
#else
    return static_cast<long>(getpid());
#endif
}
static std::filesystem::path sk_scratch_dir() {
    if (const char *d = std::getenv("SK_TEST_SCRATCH_DIR"); d && *d) return std::filesystem::path(d);
    return std::filesystem::temp_directory_path();
}
/* Removes its tracked paths when the per-case scope ends (including every early `continue`),
 * so a failed or aborted case never leaves scratch files behind. */
struct ScratchFiles {
    std::vector<std::string> paths;
    ~ScratchFiles() { for (const auto &p : paths) { std::error_code ec; std::filesystem::remove(p, ec); } }
};

struct Case { const char *stage, *family, *env; int32_t mode = SK_TTS_MODE_DEFAULT; };   // mode: record_family's tts_mode
static const Case CASES[] = {
    {"tts", "moss_tts_nano", "SK_TEST_TTS_MOSS_DIR"},     {"tts", "supertonic", "SK_TEST_TTS_SUPERTONIC_DIR"},
    {"tts", "qwen3_tts", "SK_TEST_TTS_QWEN3_DIR"},        {"tts", "omnivoice", "SK_TEST_TTS_OMNIVOICE_DIR"},
    {"tts", "pocket_tts", "SK_TEST_TTS_POCKET_DIR"},      {"tts", "voxcpm1", "SK_TEST_TTS_VOXCPM1_DIR"},
    {"tts", "voxcpm2", "SK_TEST_TTS_VOXCPM2_DIR"},        {"tts", "irodori_tts", "SK_TEST_TTS_IRODORI_DIR"},
    {"tts", "index_tts2", "SK_TEST_TTS_INDEX_DIR"},      {"tts", "ming3_tts", "SK_TEST_TTS_MING3_DIR"},
    {"tts", "m5_tts_voiceclone", "SK_TEST_TTS_M5_CLONE_DIR"},  {"tts", "cosyvoice3", "SK_TEST_TTS_COSYVOICE3_DIR"},
    {"tts", "fireredtts3_base", "SK_TEST_TTS_FIRERED_BASE_DIR"}, {"tts", "fireredtts3_instruct", "SK_TEST_TTS_FIRERED_INSTRUCT_DIR"},
    {"tts", "m5_tts_customvoice", "SK_TEST_TTS_M5_CUSTOM_DIR"},     {"tts", "zonos3", "SK_TEST_TTS_ZONOS3_GGUF"},
    // Two checkpoints under one family string: Realistic and Preview.
    {"tts", "audio8_tts", "SK_TEST_TTS_AUDIO8_REALISTIC_DIR"},     {"tts", "audio8_tts", "SK_TEST_TTS_AUDIO8_PREVIEW_DIR"},
    {"tts", "lfm3_audio", "SK_TEST_TTS_LFM3_GGUF"},
    // batch 2: dots_tts and vibevoice ship two checkpoints each, lfm2_audio two languages.
    {"tts", "chatterbox", "SK_TEST_TTS_CHATTERBOX_DIR"},  {"tts", "magpie_tts", "SK_TEST_TTS_MAGPIE_DIR"},
    {"tts", "kokoro_tts", "SK_TEST_TTS_KOKORO_DIR"},      {"tts", "miotts", "SK_TEST_TTS_MIOTTS_GGUF"},
    {"tts", "dots_tts_soar", "SK_TEST_TTS_DOTS_SOAR_DIR"}, {"tts", "dots_tts_mf", "SK_TEST_TTS_DOTS_MF_DIR"},
    {"tts", "vibevoice", "SK_TEST_TTS_VIBEVOICE_DIR"},    {"tts", "vibevoice_7b", "SK_TEST_TTS_VIBEVOICE7B_DIR"},
    {"tts", "voxmel_tts", "SK_TEST_TTS_VOXMEL_DIR"},      {"tts", "plapre", "SK_TEST_TTS_PLAPRE_DIR"},
    {"tts", "lfm2_audio_en", "SK_TEST_TTS_LFM2_GGUF"},    {"tts", "lfm2_audio_ja", "SK_TEST_TTS_LFM2_JP_GGUF"},
    {"tts", "glm_tts", "SK_TEST_TTS_GLM_DIR"},            {"tts", "kitten_tts2", "SK_TEST_TTS_KITTEN_DIR"},
    {"tts", "neutts", "SK_TEST_TTS_NEUTTS_DIR"},
    // batch 3: sanoTTS's two graphs ship as one tts-sanotts.ops (heart-nano and the German piperlite voice).
    {"tts", "kitten_tts", "SK_TEST_TTS_KITTEN08_DIR"},    {"tts", "inflect_v2", "SK_TEST_TTS_INFLECT_DIR"},
    {"tts", "piper_tts", "SK_TEST_TTS_PIPER_DIR"},        {"tts", "sanotts_nano", "SK_TEST_TTS_SANOTTS_NANO_DIR"},
    {"tts", "sanotts_piperlite", "SK_TEST_TTS_SANOTTS_DE_DIR"}, {"tts", "soprano_tts", "SK_TEST_TTS_SOPRANO_DIR"},
    {"tts", "sopro_tts", "SK_TEST_TTS_SOPRO_DIR"},        {"tts", "tiny_voca", "SK_TEST_TTS_TINYVOCA_DIR"},
    {"tts", "gradium_phonon", "SK_TEST_TTS_GRADIUM_DIR"}, {"tts", "pocket_tts_small", "SK_TEST_TTS_POCKET_SMALL_DIR"},
    {"tts", "chatterbox_turbo", "SK_TEST_TTS_CHATTERBOX_TURBO_DIR"},
    // batch 4 (VieNeu deferred, kizuna-ai-lab/sokuji#911): breeze_tts, fish_audio, voxtral_tts and zipvoice record their
    // streaming graph, outetts its offline one (each family's default mode).
    {"tts", "outetts", "SK_TEST_TTS_OUTETTS_DIR"},        {"tts", "voxtral_tts", "SK_TEST_TTS_VOXTRAL_DIR"},
    {"tts", "zipvoice", "SK_TEST_TTS_ZIPVOICE_DIR"},      {"tts", "breeze_tts", "SK_TEST_TTS_BREEZE_DIR"},
    {"tts", "fish_audio", "SK_TEST_TTS_FISH_DIR"},
    // batch 5. Three share an older family's recording: Qwen3-TTS CustomVoice, Kitten TTS 2 Mini, Gradium Phonon 40M. No
    // chotu_tts: its engine runs on the CPU only, so it has no device graph (tests/CMakeLists.txt).
    {"tts", "qwen3_tts_custom", "SK_TEST_TTS_QWEN3_CUSTOM_DIR"}, {"tts", "kitten_tts_mini2", "SK_TEST_TTS_KITTEN_MINI2_DIR"},
    {"tts", "gradium_phonon_40m", "SK_TEST_TTS_GRADIUM40_DIR"}, {"tts", "irodori_tts_v5", "SK_TEST_TTS_IRODORI5_DIR"},
    {"tts", "irodori_tts_v5", "SK_TEST_TTS_IRODORI5_MF_DIR"}, {"tts", "libra_tts", "SK_TEST_TTS_LIBRA_DIR"},
    {"tts", "kale_tts", "SK_TEST_TTS_KALE_NANO_DIR"},     {"tts", "kale_tts", "SK_TEST_TTS_KALE_TINY_DIR"},
    {"tts", "gigaedge_tts", "SK_TEST_TTS_GIGAEDGE_DIR"},  {"tts", "reverb", "SK_TEST_TTS_REVERB_DIR"},
    {"tts", "longcat_audiodit2", "SK_TEST_TTS_LONGCAT_DIR"},
    // The offline graph of each streaming family some card loads offline (the app catalog's per-card `streaming: false`,
    // owner card 7e164bd7): tts-<family>.offline.ops, read by exactly those cards (recordingFamily in the app). Only the
    // checkpoints whose cards are offline: m5_tts's VoiceClone (CustomVoice streams) and VibeVoice 7B (1.5B streams).
    {"tts", "supertonic", "SK_TEST_TTS_SUPERTONIC_DIR", SK_TTS_MODE_OFFLINE},
    {"tts", "index_tts2", "SK_TEST_TTS_INDEX_DIR", SK_TTS_MODE_OFFLINE},
    {"tts", "audio8_tts", "SK_TEST_TTS_AUDIO8_REALISTIC_DIR", SK_TTS_MODE_OFFLINE},
    {"tts", "audio8_tts", "SK_TEST_TTS_AUDIO8_PREVIEW_DIR", SK_TTS_MODE_OFFLINE},
    {"tts", "kokoro_tts", "SK_TEST_TTS_KOKORO_DIR", SK_TTS_MODE_OFFLINE},
    {"tts", "plapre", "SK_TEST_TTS_PLAPRE_DIR", SK_TTS_MODE_OFFLINE},
    {"tts", "m5_tts_voiceclone", "SK_TEST_TTS_M5_CLONE_DIR", SK_TTS_MODE_OFFLINE},
    {"tts", "vibevoice_7b", "SK_TEST_TTS_VIBEVOICE7B_DIR", SK_TTS_MODE_OFFLINE},
    // Soprano too: one chunk per sentence anyway (streaming ledger, Task 19).
    {"tts", "soprano_tts", "SK_TEST_TTS_SOPRANO_DIR", SK_TTS_MODE_OFFLINE},
    {"asr", "whisper", "SK_TEST_ASR_GGUF"},               {"asr", "moonshine_streaming", "SK_TEST_ASR_STREAM_GGUF"},
    {"translate", "qwen3", "SK_TEST_TRANSLATE_GGUF"},
};

static std::set<std::string> spellings(const sk_op_recording &r) {
    std::set<std::string> s;
    // host= is part of the compared key: which side of audio.cpp's host/device split a node
    // came from is exactly what a backend-type refactor upstream would move, and moving it
    // silently would change what the coverage gate refuses.
    for (const auto &d : r.nodes)
        s.insert(sk_op_spelling(d, nullptr) + " ne0=" + std::to_string(d.ne0_src0) + " host=" + std::to_string(d.host ? 1 : 0));
    return s;
}
static bool read_file(const std::string &p, std::string &out) {
    std::ifstream f(p); if (!f) return false; std::stringstream ss; ss << f.rdbuf(); out = ss.str(); return true;
}

int main(int argc, char **argv) {
    const char *module_dir = argc > 1 ? argv[1] : ".";
    const char *supertonic = std::getenv("SK_TEST_TTS_SUPERTONIC_DIR");
    int present = 0, failures = 0;
    for (const Case &c : CASES) if (std::getenv(c.env) && *std::getenv(c.env)) ++present;
    if (present == 0) { std::printf("test_ops_coverage: no models present, skipping\n"); return 77; }
    if (!supertonic) { std::printf("test_ops_coverage: SK_TEST_TTS_SUPERTONIC_DIR is required (reference clip)\n"); return 1; }

    sk_record_register_device();
    sk_init_options opts = {}; opts.abi_version = SK_ABI_VERSION; opts.n_threads = 4; opts.module_dir = module_dir;
    assert(sk_init(&opts) == SK_OK);
    sk_device devs[16]; const int n = sk_devices(devs, 16);
    const sk_device *cpu = nullptr, *rec = nullptr;
    for (int i = 0; i < n; ++i) { if (devs[i].kind == SK_DEVICE_CPU) cpu = &devs[i]; if (std::strcmp(devs[i].name, "SKREC0") == 0) rec = &devs[i]; }
    assert(cpu && rec);
    /* F2: a tts recording is only meaningful on a real non-host device — audio.cpp builds a
     * different graph on a host backend, so re-recording on CPU and diffing against a
     * device recording would report the backend difference as engine drift. A CPU-only
     * build (every CI lane without a GPU) therefore SKIPS the tts families outright; it still
     * gates asr/translate, which record on the fake device and are backend-agnostic. */
    const sk_device *tts_dev = tts_record_device(devs, n);
    if (!tts_dev) std::printf("test_ops_coverage: no non-CPU device — tts families will be skipped\n");

    /* A checkpoint's family string (m5_tts_voiceclone) ships under audio.cpp's family (m5_tts), and
     * one family's checkpoints build different graphs (fireredtts3 Instruct uses nodes Base never
     * does), so the shipped recording is their union (record_ops --merge) and the cases sharing a
     * key are compared as one: every present checkpoint is re-recorded and merged. With only some
     * of them present, a shipped node may belong to an absent one, so only the engine-now-uses
     * direction is asserted. */
    auto key_of = [](const Case &c) { return recording_key(c.stage, c.family, c.mode); };
    /* An offline recording no case re-records would never be checked against the engine: every shipped one is a key. */
    for (int b = 0; b < sk_ops_blob_count(); ++b) {
        const char *stage = nullptr, *family = nullptr, *text = nullptr;
        sk_ops_blob_at(b, &stage, &family, &text);
        const std::string fam(family);
        if (fam.size() <= std::strlen(OFFLINE_RECORDING) || fam.compare(fam.size() - std::strlen(OFFLINE_RECORDING), std::string::npos, OFFLINE_RECORDING) != 0) continue;
        bool covered = false;
        for (const Case &c : CASES) covered = covered || (std::string(c.stage) == stage && key_of(c) == fam);
        if (!covered) { std::printf("FAIL: %s/%s ships but no case records it\n", stage, family); ++failures; }
    }
    /* A speech family that aborts on the recording device has no device graph to record and ships none; re-recording it
     * would abort this whole test (tests/CMakeLists.txt lists them, with why). */
    std::set<std::string> unrecorded;
    { std::istringstream ms(SK_TEST_UNRECORDED_TTS); for (std::string f; std::getline(ms, f, ',');) if (!f.empty()) unrecorded.insert(f); }
    std::set<std::string> done;
    for (const Case &first : CASES) {
        const std::string key = key_of(first);
        if (!done.insert(std::string(first.stage) + "/" + key).second) continue;
        if (std::string(first.stage) == "tts" && unrecorded.count(key)) {
            std::printf("SKIPPED: tts/%s aborts on the recording device and ships no recording (tests/CMakeLists.txt)\n", key.c_str());
            continue;
        }
        std::vector<const Case *> members, present_members;
        for (const Case &c : CASES) if (std::string(c.stage) == first.stage && key_of(c) == key) members.push_back(&c);
        for (const Case *c : members) {
            const char *m = std::getenv(c->env);
            if (m && *m) present_members.push_back(c);
            else std::printf("SKIPPED: %s/%s (%s unset)\n", c->stage, c->family, c->env);
        }
        if (present_members.empty()) continue;
        const char *stage = nullptr, *family = nullptr, *text = nullptr; bool found = false;
        for (int b = 0; b < sk_ops_blob_count(); ++b) {
            sk_ops_blob_at(b, &stage, &family, &text);
            if (std::string(stage) == first.stage && family == key) { found = true; break; }
        }
        if (!found) { std::printf("FAIL: %s/%s has a model but no shipped recording\n", first.stage, key.c_str()); ++failures; continue; }
        sk_op_recording shipped; std::string err;
        assert(sk_ops_parse(text, shipped, err));
        /* Checked on EVERY box, before the device skip below: a shipped tts recording taken on
         * a host backend is the F2 defect itself, and it is readable from the file alone. Behind
         * the skip it would be unreachable on exactly the CPU-only machines most likely to have
         * produced it. */
        if (std::string(first.stage) == "tts" && (shipped.recorded_on.empty() || shipped.recorded_on == "cpu")) {
            std::printf("FAIL %s/%s: shipped recording is '# recorded-on: %s' — tts must be recorded on a device\n",
                        first.stage, key.c_str(), shipped.recorded_on.empty() ? "(missing)" : shipped.recorded_on.c_str());
            ++failures;
        }
        // Re-recording a tts family is only meaningful on a real device; the comparison stops here.
        if (std::string(first.stage) == "tts" && !tts_dev) { std::printf("SKIPPED (no device): %s/%s\n", first.stage, key.c_str()); continue; }
        const sk_device *dev = std::string(first.stage) == "tts" ? tts_dev : rec;
        ScratchFiles scratch;
        sk_op_recording live; bool recorded = false, ok = true;
        for (const Case *c : present_members) {
            // translate records flash attention on (1) and off (2): the shipped file is both.
            const std::vector<int> fas = std::string(c->stage) == "translate" ? std::vector<int>{1, 2} : std::vector<int>{1};
            for (int fa : fas) {
                // The case's index too: two checkpoints may share a family string (audio8_tts).
                const std::string tmp = (sk_scratch_dir() / ("sk-live-" + std::to_string(sk_getpid()) + "-" + c->stage + "-" + c->family +
                                                             "-" + std::to_string(c - CASES) + "-fa" + std::to_string(fa) + ".ops")).string();
                scratch.paths.push_back(tmp);
                if (record_family(c->stage, c->family, std::getenv(c->env), dev, tmp, fa, supertonic, c->mode) <= 0) {
                    std::printf("FAIL %s/%s: recorded nothing (flash_attn %d)\n", c->stage, c->family, fa); ++failures; ok = false; break;
                }
                std::string live_text; read_file(tmp, live_text);
                sk_op_recording one; assert(sk_ops_parse(live_text, one, err));
                if (!recorded) { live = one; recorded = true; } else sk_ops_merge(live, one);
            }
            if (!ok) break;
        }
        if (!ok) continue;
        const bool partial = present_members.size() < members.size();
        const auto a = spellings(shipped), bset = spellings(live);
        int before = failures;
        for (const auto &s : bset) if (!a.count(s)) { std::printf("FAIL %s/%s: engine now uses %s (not in shipped recording)\n", first.stage, key.c_str(), s.c_str()); ++failures; }
        if (!partial) {
            for (const auto &s : a) if (!bset.count(s)) { std::printf("FAIL %s/%s: shipped recording lists %s (engine no longer uses it)\n", first.stage, key.c_str(), s.c_str()); ++failures; }
            if (shipped.dtypes_in_file != live.dtypes_in_file) { std::printf("FAIL %s/%s: dtypes-in-file changed (upstream re-quantised?)\n", first.stage, key.c_str()); ++failures; }
        } else {
            // A merged recording lists a dtype without ":vector" when any checkpoint holds matrices of it: that covers one whose
            // tensors of it are all vectors (Qwen3-TTS CustomVoice's bf16).
            const auto listed = [&](const std::string &d) { return std::find(shipped.dtypes_in_file.begin(), shipped.dtypes_in_file.end(), d) != shipped.dtypes_in_file.end(); };
            for (const auto &t : live.dtypes_in_file)
                if (!listed(t) && !listed(t.substr(0, t.find(':')))) {
                    std::printf("FAIL %s/%s: a checkpoint now holds %s (not in shipped dtypes-in-file)\n", first.stage, key.c_str(), t.c_str()); ++failures;
                }
        }
        std::printf("%s/%s: %zu nodes from %zu of %zu checkpoint(s), %s\n", first.stage, key.c_str(), live.nodes.size(),
                    present_members.size(), members.size(), failures == before ? (partial ? "ok (partial)" : "ok") : "DIFF");
    }
    return failures ? 1 : 0;
}
