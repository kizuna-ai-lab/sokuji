// sk_tts_request: every per-family difference in what sk_tts_synth sends audio.cpp, checked without a
// model. The existing nine families' cases pin today's behaviour; the batch-1 families' values come
// from work/native-ggml1/batch1-facts.md (one section per family, file:line citations there).
#include "sk_tts_request.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <thread>
#include <vector>

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef NOMINMAX
#    define NOMINMAX
#  endif
#  include <windows.h>
#  include <aclapi.h>
#  include <sddl.h>
#  if defined(_MSC_VER)
#    pragma comment(lib, "advapi32.lib")
#  endif
#endif

using namespace sk::tts;

static int failures = 0;
#define EXPECT(cond, msg)                                                                     \
    do {                                                                                      \
        if (!(cond)) { std::printf("FAIL %s:%d %s\n", __FILE__, __LINE__, msg); ++failures; } \
    } while (0)

static const FamilyInfo &fam(const char *name) {
    const FamilyInfo *f = find_family(name);
    if (!f) { std::printf("FAIL: family %s missing\n", name); std::exit(1); }
    return *f;
}

static RequestInputs in(const char *language) {
    RequestInputs r{};
    r.language = language;
    r.speed = 1.0f;
    return r;
}
static RequestInputs with_clip(const char *language, const char *ref_text) {
    RequestInputs r = in(language);
    r.has_clone = true;
    r.ref_text = ref_text;
    return r;
}
static RequestInputs with_preset(const char *language, const char *preset) {
    RequestInputs r = in(language);
    r.has_preset = true;
    r.preset = preset;
    return r;
}
static bool has(const RequestPlan &p, const char *k) { return p.options.count(k) > 0; }
static std::string opt(const RequestPlan &p, const char *k) { auto it = p.options.find(k); return it == p.options.end() ? "<unset>" : it->second; }

static void existing_families() {
    // qwen3_tts: any language becomes "auto"; it samples as audio.cpp does (greedy decoding ran on past the text:
    // 141 characters became 19.8 s of audio instead of 9.9 s on the official CLI), seed 0 keeps it repeatable.
    RequestPlan p = plan_request(fam("qwen3_tts"), in("en"));
    EXPECT(p.error.empty() && p.text_language == "auto", "qwen3 language auto");
    EXPECT(p.options.size() == 1 && opt(p, "seed") == "0", "qwen3 samples by its own default: seed only");
    EXPECT(!has(plan_request(fam("index_tts2"), in("en")), "do_sample"), "index_tts2 samples by its own default");
    p = plan_request(fam("qwen3_tts"), with_clip("ja", "hello"));
    EXPECT(p.send_clip && opt(p, "reference_text") == "hello", "qwen3 clip + transcript");

    // irodori_tts: strict — language option "ja", seed, nothing else, even with a transcript.
    p = plan_request(fam("irodori_tts"), with_clip("ja", "こんにちは"));
    EXPECT(p.options.size() == 2 && opt(p, "language") == "ja" && opt(p, "seed") == "0", "irodori options");
    EXPECT(p.send_clip && !has(p, "reference_text") && !has(p, "do_sample"), "irodori drops transcript and do_sample");

    // index_tts2: language goes to the options, lower-cased.
    p = plan_request(fam("index_tts2"), with_clip("JA", ""));
    EXPECT(opt(p, "language") == "ja", "index_tts2 language option");

    // supertonic: speed becomes speaking_rate; a preset is a cached voice id.
    RequestInputs s = with_preset("en", "M1");
    s.speed = 1.2f;
    p = plan_request(fam("supertonic"), s);
    EXPECT(opt(p, "speaking_rate") == std::to_string(1.2f), "supertonic speaking_rate");
    EXPECT(p.cached_voice_id == "M1", "supertonic preset");

    // voxcpm2 streaming refuses its own retry default.
    RequestInputs v = in("en");
    v.streaming_session = true;
    p = plan_request(fam("voxcpm2"), v);
    EXPECT(opt(p, "retry_badcase") == "false", "voxcpm2 streaming retry_badcase");

    // moss_tts_nano samples its stop decision.
    p = plan_request(fam("moss_tts_nano"), in("en"));
    EXPECT(opt(p, "do_sample") == "true", "moss do_sample");
}

static void ming3() {
    const FamilyInfo &f = fam("ming3_tts");
    RequestPlan p = plan_request(f, in("en"));
    EXPECT(p.error.empty() && !has(p, "do_sample") && opt(p, "seed") == "0", "ming3 options");
    for (const char *l : {"en", "ja", "zh", "ko", "de", "fr", "es"})
        EXPECT(plan_request(f, in(l)).text_language == l, "ming3 passes its languages");
    EXPECT(plan_request(f, in("it")).text_language.empty(), "ming3 blanks other languages");
    p = plan_request(f, with_preset("en", "US_Emma"));
    EXPECT(opt(p, "template_name") == "ip" && opt(p, "voice_id") == "US_Emma" && p.cached_voice_id.empty(), "ming3 preset");
    p = plan_request(f, with_clip("en", "ref"));
    EXPECT(p.send_clip && opt(p, "reference_text") == "ref", "ming3 clip + transcript");
    EXPECT((static_presets(f) == std::vector<std::string>{"US_Emma", "US_James", "UK_George", "UK_Charlotte"}), "ming3 presets");
}

static void m5() {
    const FamilyInfo &clone = fam("m5_tts_voiceclone");
    EXPECT(std::string(clone.engine_family) == "m5_tts" && clone.transcript_required, "m5 voiceclone row");
    EXPECT(!plan_request(clone, with_clip("en", "")).error.empty(), "m5 voiceclone needs a transcript");
    EXPECT(!plan_request(clone, in("en")).error.empty(), "m5 voiceclone needs a clip");
    RequestPlan p = plan_request(clone, with_clip("en", "ref"));
    EXPECT(p.error.empty() && p.text_language == "en" && opt(p, "reference_text") == "ref", "m5 voiceclone en");
    EXPECT(plan_request(clone, with_clip("yue", "ref")).text_language == "yue", "m5 yue");
    EXPECT(!plan_request(clone, with_clip("es", "ref")).error.empty(), "m5 refuses es");

    const FamilyInfo &custom = fam("m5_tts_customvoice");
    EXPECT(!custom.clones, "m5 customvoice does not clone");
    p = plan_request(custom, with_clip("en", "ref"));
    EXPECT(p.error.empty() && !p.send_clip && !has(p, "reference_text"), "m5 customvoice drops a clip");
    EXPECT(plan_request(custom, with_preset("en", "1")).cached_voice_id == "1", "m5 customvoice preset");
    EXPECT((static_presets(custom) == std::vector<std::string>{"1"}), "m5 customvoice presets");
}

static void cosyvoice3() {
    const FamilyInfo &f = fam("cosyvoice3");
    RequestPlan p = plan_request(f, with_clip("en", "ref"));
    EXPECT(opt(p, "template_name") == "zero_shot" && opt(p, "reference_text") == "ref", "cosyvoice zero_shot");
    p = plan_request(f, with_clip("en", ""));
    EXPECT(opt(p, "template_name") == "cross_lingual" && !has(p, "reference_text"), "cosyvoice cross_lingual");
    EXPECT(!plan_request(f, in("en")).error.empty(), "cosyvoice needs a clip");
    EXPECT(!has(p, "do_sample"), "cosyvoice no do_sample");
}

static void zonos3() {
    const FamilyInfo &f = fam("zonos3");
    for (const char *l : {"en", "pt", "zh", "ja", "ko", "fr", "de", "es", "it"})
        EXPECT(opt(plan_request(f, in(l)), "language") == l, "zonos3 language option");
    EXPECT(!plan_request(f, in("ru")).error.empty(), "zonos3 refuses ru");
    RequestPlan p = plan_request(f, with_clip("en", "ref"));
    EXPECT(p.send_clip && !has(p, "reference_text") && !has(p, "do_sample") && opt(p, "seed") == "0", "zonos3 never sends a transcript");
}

static void audio8() {
    const FamilyInfo &f = fam("audio8_tts");
    RequestPlan p = plan_request(f, with_clip("ja", "ref"));
    EXPECT(p.error.empty() && opt(p, "reference_text") == "ref" && p.text_language == "ja", "audio8 clip + transcript");
    EXPECT(!plan_request(f, with_clip("ja", "")).error.empty(), "audio8 needs a transcript with a clip");
    EXPECT(plan_request(f, in("en")).error.empty(), "audio8 bare synth");
}

static void fireredtts3() {
    const FamilyInfo &base = fam("fireredtts3_base");
    EXPECT(base.task == Task::VoiceCloning && std::string(base.engine_family) == "fireredtts3", "fireredtts3 base row");
    const char *pairs[][2] = {{"en", "English"}, {"ja", "Japanese"}, {"zh", "Chinese"}, {"yue", "Cantonese"}, {"ko", "Korean"}};
    for (auto &pr : pairs)
        EXPECT(opt(plan_request(base, with_clip(pr[0], "")), "language") == pr[1], "fireredtts3 full language name");
    EXPECT(!plan_request(base, in("en")).error.empty(), "fireredtts3 base needs a clip");
    const FamilyInfo &instruct = fam("fireredtts3_instruct");
    EXPECT(instruct.task == Task::Tts, "fireredtts3 instruct is a Tts session");
    EXPECT(!plan_request(instruct, in("en")).error.empty(), "fireredtts3 instruct needs a clip");
    RequestPlan p = plan_request(instruct, with_clip("en", "ref"));
    EXPECT(opt(p, "language") == "English" && opt(p, "reference_text") == "ref" && !has(p, "do_sample"), "fireredtts3 instruct clone");
}

static void lfm3() {
    const FamilyInfo &f = fam("lfm3_audio");
    RequestPlan p = plan_request(f, with_clip("ja", "ref"));
    EXPECT(p.error.empty() && !p.send_clip && !has(p, "reference_text") && !has(p, "do_sample"), "lfm3 drops clip and transcript");
    EXPECT(plan_request(f, in("ja")).text_language == "ja", "lfm3 ja");
    EXPECT(plan_request(f, in("th")).text_language == "auto", "lfm3 unknown language is auto");
    EXPECT(plan_request(f, with_preset("en", "japanese_male")).cached_voice_id == "japanese_male", "lfm3 preset");
    const auto presets = static_presets(f);
    EXPECT(presets.size() == 38 && presets.front() == "american_english_female", "lfm3 presets");
}

// Batch 2 (work/native-ggml1/batch2-facts.md: A§n = part A, B§n = part B; each family's "Fills").
static void chatterbox() {
    const FamilyInfo &f = fam("chatterbox");
    RequestPlan p = plan_request(f, with_clip("pt-BR", "ref"));
    EXPECT(p.error.empty() && p.text_language == "pt", "chatterbox pt-BR is pt");
    EXPECT(p.send_clip && !has(p, "reference_text"), "chatterbox never sends the transcript");
    // Chatterbox's S3Gen and T3 read seed 0 as "pick a random one" (choose_seed, s3gen_runtime.cpp:2377): it gets 1.
    EXPECT(p.options.size() == 1 && opt(p, "seed") == "1", "chatterbox options: a nonzero seed only, it samples by its own default");
    EXPECT(plan_request(f, with_clip("en", "")).text_language == "en", "chatterbox en");
    EXPECT(!plan_request(f, with_clip("ja", "")).error.empty(), "chatterbox refuses ja");
    EXPECT(!plan_request(f, in("en")).error.empty(), "chatterbox needs a clip");
}

static void magpie() {
    const FamilyInfo &f = fam("magpie_tts");
    EXPECT(plan_request(f, in("ar")).text_language == "ar", "magpie ar");
    EXPECT(plan_request(f, in("pt")).text_language == "pt", "magpie pt");
    EXPECT(!plan_request(f, in("ja")).error.empty(), "magpie refuses ja");
    RequestPlan p = plan_request(f, with_preset("en", "Leo"));
    EXPECT(p.error.empty() && p.cached_voice_id == "Leo", "magpie preset");
    p = plan_request(f, with_clip("en", "ref"));
    EXPECT(p.error.empty() && !p.send_clip && p.options.size() == 1 && opt(p, "seed") == "0", "magpie drops a clip; seed only");
    EXPECT(static_presets(f) == std::vector<std::string>({"Aria", "Jason", "John", "Leo", "Sofia"}), "magpie presets");
}

static void kokoro() {
    const FamilyInfo &f = fam("kokoro_tts");
    const std::pair<const char *, const char *> defaults[] = {{"en", "af_heart"}, {"es", "ef_dora"}, {"fr", "ff_siwis"},
        {"hi", "hf_alpha"}, {"it", "if_sara"}, {"pt", "pf_dora"}, {"zh", "zf_xiaobei"}};
    for (const auto &[lang, voice] : defaults) {
        const RequestPlan p = plan_request(f, in(lang));
        EXPECT(p.error.empty() && p.cached_voice_id == voice && p.text_language.empty(), "kokoro voice from language");
    }
    EXPECT(plan_request(f, with_preset("en", "bf_emma")).cached_voice_id == "bf_emma", "kokoro keeps a matching preset");
    EXPECT(plan_request(f, with_preset("fr", "af_heart")).cached_voice_id == "ff_siwis", "kokoro: the language wins over another language's voice");
    EXPECT(!plan_request(f, in("ja")).error.empty(), "kokoro refuses ja");
    RequestInputs fast = in("en");
    fast.speed = 1.2f;
    const RequestPlan p = plan_request(f, fast);
    EXPECT(opt(p, "speed") == "1.200000" && !has(p, "do_sample") && !has(p, "language"), "kokoro speed, no do_sample or language");
    const auto presets = static_presets(f);
    EXPECT(presets.size() == 54 && presets.front() == "af_heart" && presets.back() == "zm_yunyang", "kokoro presets");
}

static void miotts() {
    const FamilyInfo &f = fam("miotts");
    EXPECT(plan_request(f, with_clip("en", "")).error.empty() && plan_request(f, with_clip("ja", "")).error.empty(), "miotts en ja");
    EXPECT(!plan_request(f, with_clip("zh", "")).error.empty(), "miotts refuses zh");
    EXPECT(!plan_request(f, in("en")).error.empty(), "miotts needs a clip");
    const RequestPlan p = plan_request(f, with_clip("en", "ref"));
    EXPECT(p.options.size() == 1 && opt(p, "seed") == "0", "miotts options: seed only, it samples by its own default");
}

static void dots() {
    const FamilyInfo &soar = fam("dots_tts_soar"), &mf = fam("dots_tts_mf");
    // dots.tts: "Omitting --prompt-audio falls back to random-voice sampling, which is only meaningful on a fine-tuned
    // single-speaker checkpoint" (studio-dots-ai/dots.tts README): a clip is required. Its Cantonese tag is the name.
    EXPECT(!plan_request(soar, in("en")).error.empty(), "dots needs a clip");
    EXPECT(plan_request(soar, with_clip("en", "")).text_language == "en", "dots en tag");
    EXPECT(plan_request(soar, with_clip("yue", "")).text_language == "Cantonese", "dots Cantonese tag");
    EXPECT(plan_request(soar, with_clip("auto", "")).text_language.empty(), "dots never auto");
    // SOAR with a clip and its transcript fails from the second utterance of a session on ("Cannot allocate
    // dots_tts.flow.prefix persistent tensors", its DiT prefix cache, flow_soar.cpp:79-108; GB10 and RTX 4070 Vulkan): SOAR
    // clones from the clip alone; MeanFlow keeps the transcript.
    RequestPlan p = plan_request(soar, with_clip("en", "ref"));
    EXPECT(p.send_clip && !has(p, "reference_text") && !has(p, "do_sample"), "dots soar clones from the clip alone");
    p = plan_request(mf, with_clip("en", "ref"));
    EXPECT(p.send_clip && opt(p, "reference_text") == "ref" && !has(p, "do_sample"), "dots mf clip + transcript");
    EXPECT(!has(plan_request(soar, with_clip("en", "")), "reference_text"), "dots transcript only with a clip");
    EXPECT(!has(plan_request(soar, with_clip("en", "")), "num_inference_steps"), "dots soar default steps");
    EXPECT(opt(plan_request(mf, with_clip("en", "")), "num_inference_steps") == "4", "dots mf four steps");
}

static void vibevoice() {
    const FamilyInfo &f = fam("vibevoice");
    EXPECT(plan_request(f, in("en")).error.empty() && plan_request(f, in("zh")).error.empty(), "vibevoice en zh");
    EXPECT(!plan_request(f, in("ja")).error.empty(), "vibevoice refuses ja");
    EXPECT(prepare_text(f, "Hello.\nHow are you?\n\n") == "Speaker 1: Hello. How are you?", "vibevoice one speaker line");
    EXPECT(prepare_text(f, "  a \t b  ") == "Speaker 1: a b", "vibevoice collapses whitespace");
    // The 7B checkpoint is its own name so it can be GPU-only (owner, card f2231f4c); it plans exactly like the 1.5B.
    const FamilyInfo &big = fam("vibevoice_7b");
    EXPECT(std::string(big.engine_family) == "vibevoice", "vibevoice 7b loads as vibevoice");
    EXPECT(!plan_request(big, in("ja")).error.empty() && plan_request(big, in("zh")).error.empty(), "vibevoice 7b en/zh only");
    EXPECT(prepare_text(big, "Hello.\nThere.") == "Speaker 1: Hello. There.", "vibevoice 7b one speaker line");
}

static void voxmel() {
    const FamilyInfo &f = fam("voxmel_tts");
    EXPECT(!plan_request(f, with_clip("en", "")).error.empty(), "voxmel needs the transcript with a clip");
    RequestInputs bare = in("en");
    bare.ref_text = "ref";
    const RequestPlan p = plan_request(f, bare);
    EXPECT(p.error.empty() && p.options.size() == 1 && opt(p, "seed") == "0", "voxmel bare: seed only");
    EXPECT(opt(plan_request(f, with_clip("zh", "ref")), "reference_text") == "ref", "voxmel clip + transcript");
    EXPECT(!plan_request(f, in("ja")).error.empty(), "voxmel refuses ja");
}

static void plapre() {
    const FamilyInfo &f = fam("plapre");
    EXPECT(plan_request(f, in("da")).error.empty(), "plapre da");
    EXPECT(!plan_request(f, in("en")).error.empty(), "plapre refuses en");
    EXPECT(plan_request(f, with_preset("da", "ida")).cached_voice_id == "ida", "plapre preset");
    EXPECT(static_presets(f) == std::vector<std::string>({"tor", "ida", "liv", "ask", "kaj"}), "plapre presets");
}

static void lfm2() {
    const FamilyInfo &en = fam("lfm2_audio_en"), &ja = fam("lfm2_audio_ja");
    EXPECT(plan_request(en, in("en")).text_language == "en", "lfm2 en");
    EXPECT(plan_request(en, in("auto")).text_language == "auto", "lfm2 en auto");
    EXPECT(!plan_request(en, in("ja")).error.empty(), "lfm2 en refuses ja");
    EXPECT(plan_request(en, with_preset("en", "uk_female")).cached_voice_id == "uk_female", "lfm2 en preset");
    RequestPlan p = plan_request(en, with_clip("en", "ref"));
    EXPECT(p.error.empty() && !p.send_clip && !has(p, "reference_text") && !has(p, "do_sample"), "lfm2 drops clip and transcript");
    EXPECT(static_presets(en) == std::vector<std::string>({"us_male", "us_female", "uk_male", "uk_female"}), "lfm2 en presets");
    EXPECT(plan_request(ja, in("ja")).text_language == "ja", "lfm2 ja");
    p = plan_request(ja, with_preset("ja", "us_male"));
    EXPECT(p.error.empty() && p.cached_voice_id.empty(), "lfm2 ja drops a preset");
    EXPECT(static_presets(ja).empty(), "lfm2 ja has no presets");
}

static void glm() {
    const FamilyInfo &f = fam("glm_tts");
    EXPECT(!plan_request(f, in("zh")).error.empty(), "glm needs a clip");
    EXPECT(!plan_request(f, with_clip("zh", "")).error.empty(), "glm needs the clip's transcript");
    const RequestPlan p = plan_request(f, with_clip("zh", "ref"));
    EXPECT(p.error.empty() && opt(p, "reference_text") == "ref" && opt(p, "seed") == "0" && !has(p, "do_sample"), "glm clip + transcript");
    EXPECT(!plan_request(f, with_clip("ja", "ref")).error.empty(), "glm refuses ja");
}

static void kitten() {
    const FamilyInfo &f = fam("kitten_tts2");
    const std::pair<const char *, const char *> by_lang[] = {
        {"en", "Bruno"}, {"ar", "Arabic"}, {"zh", "Chinese"}, {"fr", "French"}, {"de", "German"}, {"hi", "Hindi"},
        {"it", "Italian"}, {"pt", "Portuguese"}, {"ru", "Russian"}, {"es", "Spanish"}, {"nl", "DutchWeatherPresenter"},
        {"id", "IndonesianNewsAnchor"}, {"ja", "JapaneseTrainConductor"}, {"ko", "KoreanNewsAnchor"}, {"pl", "PolishNewsAnchor"},
        {"tr", "TurkishNewsAnchor"}};
    for (const auto &[lang, voice] : by_lang) {
        const RequestPlan p = plan_request(f, in(lang));
        EXPECT(p.error.empty() && p.cached_voice_id == voice && !has(p, "language"), "kitten voice from language");
    }
    EXPECT(plan_request(f, with_preset("de", "Luna")).cached_voice_id == "Luna", "kitten keeps a chosen preset");
    EXPECT(!plan_request(f, with_clip("en", "")).error.empty(), "kitten needs the clip's transcript");
    // Its S3Gen decoder reads seed 0 as "pick a random one", as Chatterbox does.
    EXPECT(opt(plan_request(f, in("en")), "seed") == "1" && !has(plan_request(f, in("en")), "do_sample"), "kitten seed 1, no do_sample");
    EXPECT(!plan_request(f, in("sv")).error.empty(), "kitten refuses a language it has no voice for");
    const auto presets = static_presets(f);
    EXPECT(presets.size() == 124 && presets.front() == "Bruno", "kitten presets");
}

static void neutts() {
    const FamilyInfo &f = fam("neutts");
    EXPECT(plan_request(f, in("en")).error.empty() && !plan_request(f, in("de")).error.empty(), "neutts en only");
    RequestPlan p = plan_request(f, with_clip("en", "ref"));
    EXPECT(p.error.empty() && !p.send_clip && !has(p, "reference_text"), "neutts drops a clip");
    EXPECT(plan_request(f, with_preset("en", "paul")).cached_voice_id == "paul", "neutts preset");
    EXPECT(static_presets(f) == std::vector<std::string>({"emily", "dave", "greta", "jo", "juliette", "mateo", "paul", "sophie", "steven"}), "neutts presets");
}

// Load-time companions (plan Task 2): MioCodec beside the MioTTS GGUF, and Kokoro's eSpeak data beside the library.
namespace fs = std::filesystem;
static fs::path scratch(const char *name) {
    const fs::path d = fs::temp_directory_path() / (std::string("sk_tts_request_") + name);
    std::error_code ec;
    fs::remove_all(d, ec);
    fs::create_directories(d);
    return d;
}
static void touch(const fs::path &p) { fs::create_directories(p.parent_path()); std::ofstream(p) << "x"; }
static void set_env(const char *k, const char *v) {
#if defined(_WIN32)
    _putenv_s(k, v ? v : "");
#else
    if (v) setenv(k, v, 1); else unsetenv(k);
#endif
}

static void load_companions() {
    const FamilyInfo &mio = fam("miotts");
    fs::path root = scratch("mio_sibling");
    touch(root / "MioTTS-1.7B-GGUF" / "m.gguf");
    touch(root / "MioCodec-25Hz-44.1kHz-v2-GGUF" / "miocodec-25hz-44khz-v2-q8_0.gguf");
    SessionPlan s = plan_session(mio, root / "MioTTS-1.7B-GGUF" / "m.gguf");
    EXPECT(s.error.empty() && fs::path(s.options["miotts.codec_model_path"]) ==
           root / "MioCodec-25Hz-44.1kHz-v2-GGUF" / "miocodec-25hz-44khz-v2-q8_0.gguf", "miotts codec in the sibling folder");
    touch(root / "MioTTS-1.7B-GGUF" / "miocodec-25hz-44khz-v2-f16.gguf");
    touch(root / "MioTTS-1.7B-GGUF" / "miocodec-25hz-44khz-v2-q8_0.gguf");
    s = plan_session(mio, root / "MioTTS-1.7B-GGUF" / "m.gguf");
    EXPECT(fs::path(s.options["miotts.codec_model_path"]) == root / "MioTTS-1.7B-GGUF" / "miocodec-25hz-44khz-v2-q8_0.gguf",
           "miotts codec beside the model wins, q8_0 preferred");
    // A model directory (the C and Python tests pass one) is searched itself, not its parent.
    root = scratch("mio_dir");
    touch(root / "miotts-1.7b" / "miotts-1.7b-q8_0.gguf");
    touch(root / "miotts-1.7b" / "miocodec-25hz-44khz-v2-q8_0.gguf");
    s = plan_session(mio, root / "miotts-1.7b");
    EXPECT(fs::path(s.options["miotts.codec_model_path"]) == root / "miotts-1.7b" / "miocodec-25hz-44khz-v2-q8_0.gguf",
           "miotts codec inside a model directory");
    root = scratch("mio_none");
    touch(root / "MioTTS-1.7B-GGUF" / "m.gguf");
    s = plan_session(mio, root / "MioTTS-1.7B-GGUF" / "m.gguf");
    EXPECT(s.error.find("MioCodec") != std::string::npos && s.options.empty(), "miotts without its codec is refused (Review Focus 4)");
    EXPECT(plan_session(fam("kokoro_tts"), root / "x.gguf").options.empty() && plan_session(fam("kokoro_tts"), root / "x.gguf").error.empty(), "kokoro session plan is empty");
    EXPECT(needs_espeak(fam("kokoro_tts")) && !needs_espeak(mio), "only kokoro needs eSpeak");
}

// Kokoro's eSpeak-ng data (sk_tts_request.h, reach_espeak_data and ensure_espeak_data). Folder names are made from UTF-8
// (u8path), so a Windows run gets the same names as a POSIX one.
static const char *const kEspeakVar = "AUDIOCPP_ESPEAK_DATA";
static fs::path scratch_u8(const char *utf8) {
    const fs::path d = fs::temp_directory_path() / fs::u8path(std::string("sk_tts_request_") + utf8);
    std::error_code ec;
    fs::remove_all(d, ec);
    fs::create_directories(d);
    return d;
}
static void write(const fs::path &p, const std::string &bytes) {
    fs::create_directories(p.parent_path());
    std::ofstream(p, std::ios::binary) << bytes;
}
static std::string slurp(const fs::path &p) {
    std::ifstream f(p, std::ios::binary);
    return {std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>()};
}
// A small espeak-ng-data under `lib`, nested like the real one (364 files, 18 MB); phondata spans several read buffers.
static fs::path make_espeak_data(const fs::path &lib, const std::string &phontab = "phontab v1") {
    const fs::path data = lib / "espeak-ng-data";
    write(data / "phontab", phontab);
    write(data / "phondata", std::string(200000, 'Z'));
    write(data / "en_dict", "en");
    write(data / "voices" / "!v" / "m1", "voice");
    write(data / "lang" / "gmw" / "en-US", "lang");
    return data;
}
static std::map<std::string, std::string> tree(const fs::path &root) {
    std::map<std::string, std::string> out;
    std::error_code ec;
    for (fs::recursive_directory_iterator it(root, ec), end; !ec && it != end; it.increment(ec))
        if (it->is_regular_file()) out[it->path().lexically_relative(root).generic_u8string()] = slurp(it->path());
    return out;
}
// Every file of `a` is in `b` with the same bytes, and `b` has no others.
static bool same_tree(const fs::path &a, const fs::path &b) {
    const auto ta = tree(a);
    return !ta.empty() && ta == tree(b);
}
static size_t entries(const fs::path &dir) {
    size_t n = 0;
    std::error_code ec;
    for (fs::directory_iterator it(dir, ec), end; !ec && it != end; it.increment(ec)) ++n;
    return n;
}
static bool ascii(const std::string &s) {
    for (unsigned char c : s)
        if (c >= 0x80) return false;
    return true;
}
static std::string espeak_var() {
    const char *v = std::getenv(kEspeakVar);
    return v ? v : "";
}
static fs::path unchanged(const fs::path &dir) { return dir; }
// eSpeak-ng as it opens a folder on Windows outside a UTF-8 code page, on any platform: audio.cpp hands it the parent's
// UTF-8 spelling, which reads back as the same folder only when it is ASCII.
static bool ascii_parent(const fs::path &data) { return ascii(data.parent_path().u8string()); }
// The modelled ways need ASCII scratch folders: not on a Windows machine whose user name puts %TEMP% outside ASCII.
static bool ascii_scratch(const char *what) {
    const std::string temp = fs::temp_directory_path().u8string();
    if (ascii(temp)) return true;
    std::printf("test_tts_request: %s not checked: the temp folder %s is not ASCII\n", what, temp.c_str());
    return false;
}
// Who controls a folder, modelled for the Copy way: a symbolic link stands for a reparse point, a folder make_private made
// belongs to the user it was made for, `foreign` folders belong to someone else and `shared` ones let others write in them.
// Records what was checked and what was made.
static const std::string kUser = "S-1-5-21-1-2-3-1001", kOther = "S-1-5-21-1-2-3-1002";
struct Trust {
    std::mutex m;
    std::set<fs::path> foreign, shared;
    std::map<fs::path, std::string> owner;
    std::vector<fs::path> asked, made;
    bool was_asked(const fs::path &d) {
        std::lock_guard<std::mutex> lock(m);
        return std::find(asked.begin(), asked.end(), d) != asked.end();
    }
};
static EspeakPlatform modelled(std::function<fs::path(const fs::path &)> short_name, fs::path copy_root,
                               std::shared_ptr<Trust> trust = std::make_shared<Trust>()) {
    EspeakPlatform p;
    p.opens = ascii_parent;
    p.short_name = std::move(short_name);
    p.copy_root = std::move(copy_root);
    p.user = kUser;
    p.distrust = [trust](const fs::path &dir, const std::string &user, bool own) -> std::string {
        std::lock_guard<std::mutex> lock(trust->m);
        trust->asked.push_back(dir);
        std::error_code ec;
        if (fs::is_symlink(dir, ec)) return "it is a reparse point";
        if (trust->foreign.count(dir)) return "it is owned by someone else";
        if (const auto it = trust->owner.find(dir); it != trust->owner.end() && it->second != user) return "it is owned by " + it->second;
        if (own && trust->shared.count(dir)) return "others may write in it";
        return "";
    };
    p.make_private = [trust](const fs::path &dir, const std::string &user, std::error_code &ec) {
        const bool made = fs::create_directory(dir, ec);
        if (made) {
            std::lock_guard<std::mutex> lock(trust->m);
            trust->made.push_back(dir);
            trust->owner[dir] = user;
        }
        return made;
    };
    return p;
}
// A user's own folder under %ProgramData% (copy_root): Sokuji-<SID>, then Sokuji-<SID>-2 ... -9.
static fs::path top(const fs::path &root, const std::string &user, int k = 1) {
    return root / ("Sokuji-" + user + (k > 1 ? "-" + std::to_string(k) : ""));
}

// Both readers of the folder a Kokoro load hands audio.cpp, `value` being AUDIOCPP_ESPEAK_DATA. audio.cpp: u8path(value)
// is that folder, named espeak-ng-data (espeak_phonemizer.cpp:159-164), holding the library's data (the folder itself, or
// a copy of it). eSpeak-ng: it gets the UTF-8 spelling of the folder's parent (espeak_phonemizer.cpp:105-107) and opens it
// with the CRT's narrow stat (speech.c:247-259), so on Windows that spelling must read back as the parent.
static void expect_reaches(const EspeakReach &r, const std::string &value, const fs::path &data, const char *what) {
    std::error_code ec;
    const fs::path got = fs::u8path(value);
    EXPECT(r.error.empty() && !value.empty() && fs::equivalent(got, r.folder, ec), what);
    EXPECT(r.way == EspeakWay::Copy ? same_tree(data, got) : fs::equivalent(got, data, ec), "the folder holds the library's eSpeak data");
    EXPECT(got.filename() == "espeak-ng-data", "the eSpeak data folder keeps its name, espeak-ng-data");
#if defined(_WIN32)
    const fs::path parent = fs::absolute(got).lexically_normal().parent_path();   // as audio.cpp computes it
    bool reads_back = false;
    try {
        reads_back = fs::path(parent.u8string()).native() == parent.native();
    } catch (const std::exception &) {
    }
    EXPECT(reads_back, "eSpeak-ng reads the parent folder's UTF-8 spelling back as that folder");
#endif
}

// This machine's platform: the data beside the library, a missing one, a non-ASCII library folder, a user's own setting.
static void espeak_beside_library() {
    set_env(kEspeakVar, nullptr);
    const fs::path lib = scratch("espeak_lib");
    const fs::path data = make_espeak_data(lib);
    EspeakReach r = ensure_espeak_data(lib);
    expect_reaches(r, espeak_var(), data, "espeak data beside the library is accepted, and the variable names it");
    if (ascii(lib.u8string()))
        EXPECT(r.way == EspeakWay::BesideLibrary && r.folder == data, "an ASCII library folder's data is used as it is");

    set_env(kEspeakVar, nullptr);
    const fs::path empty = scratch("espeak_none");
    r = ensure_espeak_data(empty);
    EXPECT(r.error.find("kokoro_tts") != std::string::npos && r.error.find("espeak-ng-data") != std::string::npos &&
               r.error.find("phontab") != std::string::npos && r.folder.empty() && espeak_var().empty(),
           "missing espeak data is named and nothing is set (Review Focus 3)");

    // A library under a non-ASCII folder (C:\Users\Jürgen\..., C:\Users\日本\...). POSIX: eSpeak-ng's stat takes the UTF-8
    // bytes as they are. Windows: whichever way it takes, both readers must reach the data, or the load is refused naming it.
    for (const char *folder : {"espeak_lib_J\xC3\xBCrgen", "espeak_lib_\xE6\x97\xA5\xE6\x9C\xAC"}) {
        set_env(kEspeakVar, nullptr);
        const fs::path dir = scratch_u8(folder);
        const fs::path d = make_espeak_data(dir);
        r = ensure_espeak_data(dir);
#if defined(_WIN32)
        if (r.error.empty()) {
            expect_reaches(r, espeak_var(), d, "a non-ASCII library folder's eSpeak data is reached by both readers");
            std::printf("test_tts_request: %s reached as %s (%s)\n", folder, r.folder.u8string().c_str(), describe(r.way));
            if (r.way == EspeakWay::Copy) {   // the real %ProgramData%\Sokuji: leave no test data there
                std::error_code ec;
                fs::remove_all(r.folder.parent_path(), ec);
            }
        } else {
            EXPECT(r.error.find(folder) != std::string::npos && espeak_var().empty(),
                   "a folder Windows offers no spelling for is refused, named in UTF-8");
        }
#else
        EXPECT(r.error.empty() && r.way == EspeakWay::BesideLibrary && espeak_var() == d.u8string(),
               "a non-ASCII library folder's data is used as it is, the variable in UTF-8");
#endif
    }

    set_env(kEspeakVar, "/elsewhere/espeak-ng-data");
    r = ensure_espeak_data(lib);
    EXPECT(r.error.empty() && r.way == EspeakWay::UserSetting && espeak_var() == "/elsewhere/espeak-ng-data",
           "a user's own espeak data setting is left alone (Review Focus 3)");
    r = ensure_espeak_data(empty);
    EXPECT(r.error.empty() && r.way == EspeakWay::UserSetting && espeak_var() == "/elsewhere/espeak-ng-data",
           "a user's own setting stands even with no data beside the library");
    set_env(kEspeakVar, nullptr);
}

// Windows' second way, modelled: the 8.3 short name of the library folder.
static void espeak_short_name() {
    if (!ascii_scratch("the 8.3 short-name way")) return;
    const fs::path dir = scratch_u8("espeak_short_J\xC3\xBCrgen");
    make_espeak_data(dir);
    // The short name stands for the same folder: a directory symlink where the platform lets a user make one, else a twin.
    const fs::path alias = scratch("espeak_short_alias") / "JURGEN~1";
    std::error_code ec;
    fs::create_directory_symlink(dir, alias, ec);
    if (ec) make_espeak_data(alias);
    std::vector<fs::path> asked;
    const EspeakPlatform p = modelled([&](const fs::path &d) { asked.push_back(d); return d == dir ? alias : d; }, {});
    EspeakReach r = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(r.error.empty() && r.way == EspeakWay::ShortName && r.folder == alias / "espeak-ng-data",
           "a non-ASCII library folder is reached by its 8.3 short name");
    EXPECT(asked.size() == 1 && asked[0] == dir, "only the library folder is shortened, never espeak-ng-data");
    EXPECT(r.folder.filename() == "espeak-ng-data" && p.opens(r.folder), "the short spelling ends in espeak-ng-data and eSpeak-ng opens it");

    asked.clear();
    const fs::path lib = scratch("espeak_short_ascii");
    const fs::path data = make_espeak_data(lib);
    r = reach_espeak_data("kokoro_tts", lib, p);
    EXPECT(r.error.empty() && r.way == EspeakWay::BesideLibrary && r.folder == data && asked.empty(),
           "a folder eSpeak-ng opens as it is is never shortened");

    // No ASCII short name and nowhere to copy to: refused, naming the folder in UTF-8.
    r = reach_espeak_data("kokoro_tts", dir, modelled(unchanged, {}));
    EXPECT(r.folder.empty() && r.error.find("kokoro_tts") != std::string::npos && r.error.find(dir.u8string()) != std::string::npos &&
               r.error.find("code page") != std::string::npos,
           "a folder with no spelling eSpeak-ng opens is refused, named in UTF-8");
}

// Windows' third way, modelled: a copy in this user's own folder under an ASCII %ProgramData%, made once and safely.
static void espeak_copy() {
    if (!ascii_scratch("the copy way")) return;
    const fs::path dir = scratch_u8("espeak_copy_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);
    const fs::path root = scratch("espeak_copy_root");   // stands for %ProgramData%
    const fs::path mine = top(root, kUser);
    const auto trust = std::make_shared<Trust>();
    const EspeakPlatform p = modelled(unchanged, root, trust);
    EspeakReach r = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(r.error.empty() && r.way == EspeakWay::Copy, "no short name: the data is copied");
    EXPECT(r.folder == mine / ("espeak-" + espeak_data_stamp(data)) / "espeak-ng-data",
           "the copy is %ProgramData%/Sokuji-<user SID>/espeak-<stamp>/espeak-ng-data");
    EXPECT(trust->made.size() == 1 && trust->made[0] == mine, "the user's folder is made this user's alone");
    EXPECT(trust->was_asked(mine) && trust->was_asked(r.folder.parent_path()) && trust->was_asked(r.folder),
           "the user's folder and every folder below it that is used are checked");
    EXPECT(same_tree(data, r.folder), "the copy holds every file, byte for byte");
    EXPECT(p.opens(r.folder), "eSpeak-ng opens the copy");
    EXPECT(entries(root) == 1 && entries(mine) == 1, "only the whole copy is left, no temporary folder");
    const fs::path first = r.folder;

    set_env(kEspeakVar, nullptr);
    r = ensure_espeak_data(dir, p);
    EXPECT(r.way == EspeakWay::Copy, "Kokoro takes the copy");
    expect_reaches(r, espeak_var(), data, "AUDIOCPP_ESPEAK_DATA names the copy in UTF-8");
    set_env(kEspeakVar, nullptr);

    // The next load reuses it: the old timestamp survives.
    const fs::file_time_type old = fs::last_write_time(first / "phontab") - std::chrono::hours(48);
    fs::last_write_time(first / "phontab", old);
    r = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(r.error.empty() && r.folder == first && fs::last_write_time(first / "phontab") == old && entries(mine) == 1,
           "a whole copy is reused, not made again");

    // A damaged copy (a file gone, a file changed) is replaced by a whole one.
    fs::remove(first / "phontab");
    write(first / "voices" / "!v" / "m1", "changed");
    r = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(r.error.empty() && r.folder == first && same_tree(data, first) && entries(mine) == 1, "a damaged copy is replaced");

    // A newer app's data (same sizes, other bytes) gets its own copy, never the stale one.
    write(data / "phontab", "phontab v2");
    r = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(r.error.empty() && r.way == EspeakWay::Copy && r.folder != first && same_tree(data, r.folder) && entries(mine) == 2,
           "other data gets its own copy");

    // Loads racing each other (other processes, here threads) all end with the one whole copy.
    const fs::path race_root = scratch("espeak_copy_race");
    const EspeakPlatform rp = modelled(unchanged, race_root);
    std::vector<EspeakReach> got(8);
    std::vector<std::thread> threads;
    for (size_t i = 0; i < got.size(); ++i) threads.emplace_back([&, i] { got[i] = reach_espeak_data("kokoro_tts", dir, rp); });
    for (std::thread &t : threads) t.join();
    bool all = true;
    for (const EspeakReach &g : got) all = all && g.error.empty() && g.way == EspeakWay::Copy && g.folder == got[0].folder;
    EXPECT(all && same_tree(data, got[0].folder) && entries(race_root) == 1 && entries(top(race_root, kUser)) == 1,
           "racing loads all get the one whole copy");

    // A %ProgramData% eSpeak-ng could not open either (non-ASCII): refused, nothing written there.
    const fs::path elsewhere = scratch_u8("espeak_copy_root_\xC3\xBC");
    r = reach_espeak_data("kokoro_tts", dir, modelled(unchanged, elsewhere));
    EXPECT(r.folder.empty() && r.error.find(dir.u8string()) != std::string::npos && r.error.find("code page") != std::string::npos &&
               entries(elsewhere) == 0,
           "a copy root eSpeak-ng cannot open is not used");

    // A %ProgramData% the user's folder cannot be made in (a file in its place): refused, naming where the copy was to go.
    const fs::path blocked = scratch("espeak_copy_blocked") / "ProgramData";
    write(blocked, "a file where the folder would be");
    r = reach_espeak_data("kokoro_tts", dir, modelled(unchanged, blocked));
    EXPECT(r.folder.empty() && r.error.find(dir.u8string()) != std::string::npos && r.error.find(blocked.u8string()) != std::string::npos,
           "a copy that cannot be made is refused, naming where it was to go");
}

// Every user may make folders in %ProgramData%, so each user's copy lives in a folder of its own that only it controls
// (modelled; the real owner, DACL and reparse-point checks are espeak_windows_trust's).
static void espeak_copy_trust() {
    if (!ascii_scratch("the copy's folder checks")) return;
    const fs::path dir = scratch_u8("espeak_trust_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);
    const std::string stamp = espeak_data_stamp(data);
    const fs::path base = scratch("espeak_trust");
    std::error_code ec;

    // Two accounts on one machine: each gets a folder of its own, and neither would use the other's.
    fs::path root = base / "two";
    fs::create_directories(root);
    auto trust = std::make_shared<Trust>();
    EspeakPlatform a = modelled(unchanged, root, trust), b = modelled(unchanged, root, trust);
    b.user = kOther;
    const EspeakReach ra = reach_espeak_data("kokoro_tts", dir, a), rb = reach_espeak_data("kokoro_tts", dir, b);
    EXPECT(ra.error.empty() && rb.error.empty() && ra.folder.parent_path().parent_path() == top(root, kUser) &&
               rb.folder.parent_path().parent_path() == top(root, kOther) && same_tree(data, ra.folder) && same_tree(data, rb.folder),
           "two different SIDs each get a folder of their own");
    EXPECT(a.distrust(top(root, kOther), kUser, true).find("owned by " + kOther) != std::string::npos &&
               b.distrust(top(root, kUser), kOther, true).find("owned by " + kUser) != std::string::npos,
           "two different SIDs never share a folder: neither would use the other's");

    // Another account squats this user's name: it made Sokuji-<SID> (so owns it) and planted a twin of the data in it.
    root = base / "squat";
    fs::create_directories(root);
    trust = std::make_shared<Trust>();
    EspeakPlatform squatter = modelled(unchanged, root, trust);
    squatter.user = kOther;
    EXPECT(squatter.make_private(top(root, kUser), kOther, ec), "the squatter made Sokuji-<this user's SID>");
    make_espeak_data(top(root, kUser) / ("espeak-" + stamp));
    EspeakReach r = reach_espeak_data("kokoro_tts", dir, modelled(unchanged, root, trust));
    EXPECT(r.error.empty() && r.folder.parent_path().parent_path() == top(root, kUser, 2) && same_tree(data, r.folder),
           "a squatted Sokuji-<SID> owned by another SID is refused and Sokuji-<SID>-2 is used");

    // Someone else's, one others may write in, or a link: left alone too, for Sokuji-<SID>-2.
    const fs::path behind = base / "behind";
    fs::create_directories(behind);
    for (int kind = 0; kind < 3; ++kind) {
        root = base / ("unusable_" + std::to_string(kind));
        fs::create_directories(root);
        const fs::path theirs = top(root, kUser);
        trust = std::make_shared<Trust>();
        if (kind == 2) {
            fs::create_directory_symlink(behind, theirs, ec);
            if (ec) continue;
        } else {
            fs::create_directories(theirs);
            (kind == 0 ? trust->foreign : trust->shared).insert(theirs);
        }
        r = reach_espeak_data("kokoro_tts", dir, modelled(unchanged, root, trust));
        EXPECT(r.error.empty() && r.folder.parent_path().parent_path() == top(root, kUser, 2) && entries(theirs) == 0 &&
                   entries(behind) == 0 && same_tree(data, r.folder),
               "a Sokuji-<SID> this user does not control is left alone for Sokuji-<SID>-2");
    }

    // All nine names unusable: refused, naming where they are and why.
    root = base / "all_taken";
    trust = std::make_shared<Trust>();
    for (int k = 1; k <= 9; ++k) {
        fs::create_directories(top(root, kUser, k));
        trust->foreign.insert(top(root, kUser, k));
    }
    r = reach_espeak_data("kokoro_tts", dir, modelled(unchanged, root, trust));
    EXPECT(r.folder.empty() && r.error.find(top(root, kUser).u8string()) != std::string::npos &&
               r.error.find("this user's alone") != std::string::npos && r.error.find("owned by someone else") != std::string::npos,
           "with no folder of this user's own the load is refused, named");

    // A stamp folder in this user's folder that is a link to a twin of the data: refused, and nothing behind it deleted.
    root = base / "stamp_link";
    fs::create_directories(top(root, kUser));
    const fs::path twin = base / "twin";
    make_espeak_data(twin);
    fs::create_directory_symlink(twin, top(root, kUser) / ("espeak-" + stamp), ec);
    if (!ec) {
        r = reach_espeak_data("kokoro_tts", dir, modelled(unchanged, root));
        EXPECT(r.folder.empty() && r.error.find("reparse point") != std::string::npos && same_tree(data, twin / "espeak-ng-data"),
               "a linked stamp folder is refused, even with the right bytes behind it, and nothing there is deleted");
    }
}

// The stamp only tells versions apart: a copy whose files hash to it but differ from the library's is replaced. These two
// contents of voices/!v/m1 give make_espeak_data's folder the same FNV-1a stamp (a cycle search over 8-byte contents).
static void espeak_copy_collision() {
    if (!ascii_scratch("the copy's byte comparison")) return;
    const unsigned char x[8] = {0x8a, 0x94, 0xe9, 0x45, 0xf4, 0xf5, 0xf4, 0x61};
    const unsigned char y[8] = {0x49, 0xd6, 0x64, 0x5f, 0xaa, 0x5f, 0x8a, 0x3d};
    const std::string ours(reinterpret_cast<const char *>(x), 8), planted(reinterpret_cast<const char *>(y), 8);
    const fs::path dir = scratch_u8("espeak_collide_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);
    write(data / "voices" / "!v" / "m1", ours);
    const EspeakPlatform p = modelled(unchanged, scratch("espeak_collide_root"));
    EspeakReach r = reach_espeak_data("kokoro_tts", dir, p);
    const fs::path copy = r.folder;
    EXPECT(r.error.empty() && same_tree(data, copy), "the copy is made");
    write(copy / "voices" / "!v" / "m1", planted);
    EXPECT(espeak_data_stamp(copy) == espeak_data_stamp(data) && !same_tree(data, copy),
           "(precondition) the changed copy keeps the stamp; if make_espeak_data changed, search a new pair");
    r = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(r.error.empty() && r.folder == copy && slurp(copy / "voices" / "!v" / "m1") == ours,
           "a copy that differs from the library's data is replaced, even with the same stamp");
}

#if defined(_WIN32)
// This machine's own readers and folders, with short names taken away: the copy fallback on a volume without 8.3 names,
// which a user cannot switch off without administrator rights.
static void espeak_windows_copy() {
    const EspeakPlatform real = this_platform();
    EXPECT(!real.copy_root.empty() && fs::is_directory(real.copy_root), "copies go under %ProgramData%");
    const fs::path ascii_lib = scratch("espeak_win_ascii");
    const fs::path ascii_data = make_espeak_data(ascii_lib);
    if (ascii(ascii_lib.u8string())) EXPECT(real.opens(ascii_data), "eSpeak-ng opens an ASCII folder as it is");
    for (const char *folder : {"espeak_win_J\xC3\xBCrgen", "espeak_win_\xE6\x97\xA5\xE6\x9C\xAC"}) {
        const fs::path dir = scratch_u8(folder);
        const fs::path data = make_espeak_data(dir);
        EspeakPlatform no_short = real;
        no_short.short_name = unchanged;
        no_short.copy_root = scratch("espeak_win_root");   // stands for %ProgramData%
        const EspeakReach r = reach_espeak_data("kokoro_tts", dir, no_short);
        std::printf("test_tts_request: %s without short names: %s\n", folder, r.error.empty() ? describe(r.way) : r.error.c_str());
        if (real.opens(data)) {
            EXPECT(r.error.empty() && r.way == EspeakWay::BesideLibrary, "a UTF-8 code page opens a non-ASCII folder as it is");
        } else if (real.opens(no_short.copy_root / "x" / "espeak-ng-data")) {
            EXPECT(r.way == EspeakWay::Copy && r.folder.parent_path().parent_path() == top(no_short.copy_root, real.user),
                   "no 8.3 name: the data is copied into Sokuji-<this user's SID>");
            expect_reaches(r, r.folder.u8string(), data, "the copy is reached by both readers");
        } else {
            EXPECT(!r.error.empty() && r.folder.empty(), "no spelling at all: refused");
        }
    }
}

// A folder with the security descriptor `sddl`.
static bool make_dir_sddl(const fs::path &dir, const std::wstring &sddl) {
    PSECURITY_DESCRIPTOR sd = nullptr;
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1, &sd, nullptr)) return false;
    SECURITY_ATTRIBUTES sa{sizeof sa, sd, FALSE};
    const bool made = CreateDirectoryW(dir.c_str(), &sa) != 0;
    LocalFree(sd);
    return made;
}

// This machine's own owner, DACL and reparse-point checks (sk_tts_request.h, Copy). eSpeak-ng's reader is modelled
// (ascii_parent), so the copy is reached whatever this machine's code page; everything else is real. Scratch folders stand
// for %ProgramData%.
static void espeak_windows_trust() {
    if (!ascii_scratch("the Windows copy checks")) return;
    const EspeakPlatform real = this_platform();
    EXPECT(real.user.rfind("S-1-", 0) == 0 && ascii(real.user) && real.distrust && real.make_private, "this user's SID names its folder");
    const std::wstring me(real.user.begin(), real.user.end());
    const fs::path dir = scratch_u8("espeak_wtrust_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);
    const fs::path base = scratch("espeak_wtrust");
    EspeakPlatform p = real;
    p.opens = ascii_parent;
    p.short_name = unchanged;
    std::error_code ec;

    // make_private: owned by this user, a protected DACL of three entries (this user, SYSTEM, Administrators).
    const fs::path made = base / "made";
    EXPECT(real.make_private(made, real.user, ec), "make_private makes a folder");
    EXPECT(real.distrust(made, real.user, true).empty(), "a folder make_private made is this user's alone");
    PACL dacl = nullptr;
    PSECURITY_DESCRIPTOR sd = nullptr;
    SECURITY_DESCRIPTOR_CONTROL control = 0;
    DWORD revision = 0;
    EXPECT(GetNamedSecurityInfoW(made.c_str(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, nullptr, nullptr, &dacl, nullptr, &sd) == ERROR_SUCCESS &&
               GetSecurityDescriptorControl(sd, &control, &revision) && (control & SE_DACL_PROTECTED) && dacl && dacl->AceCount == 3,
           "make_private's DACL is protected and has three entries");
    LocalFree(sd);

    // This user's copy lives in Sokuji-<SID>, this user's alone.
    fs::path root = base / "own";
    fs::create_directories(root);
    p.copy_root = root;
    EspeakReach r = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(r.error.empty() && r.folder.parent_path().parent_path() == top(root, real.user) &&
               real.distrust(top(root, real.user), real.user, true).empty(),
           "the copy lives in Sokuji-<this user's SID>, this user's alone");
    if (r.error.empty()) expect_reaches(r, r.folder.u8string(), data, "the copy is reached by both readers");
    else std::printf("test_tts_request: %s\n", r.error.c_str());

    // Two different SIDs never share a folder: another SID's name is its own, and it would not trust this user's folder.
    EXPECT(real.distrust(top(root, real.user), kOther, true).find("owned by " + real.user) != std::string::npos,
           "another SID does not trust this user's folder");
    EspeakPlatform q = p;
    q.user = kOther;   // a pretended account: Windows will not make a folder it owns, so its load is refused
    const EspeakReach theirs = reach_espeak_data("kokoro_tts", dir, q);
    EXPECT(theirs.folder.empty() || theirs.folder.parent_path().parent_path().filename().u8string().rfind("Sokuji-" + kOther, 0) == 0,
           "another SID never gets this user's folder");
    EXPECT(reach_espeak_data("kokoro_tts", dir, p).folder == r.folder, "and this user's copy is still its own");

    // A squatted Sokuji-<SID> owned by another account. Only an elevated process can give a folder to someone else
    // (Administrators here); otherwise the owner check is the one above.
    root = base / "squat";
    fs::create_directories(root);
    if (make_dir_sddl(top(root, real.user), L"O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;FA;;;" + me + L")")) {
        EXPECT(real.distrust(top(root, real.user), real.user, true).find("owned by S-1-5-32-544") != std::string::npos,
               "a Sokuji-<SID> owned by another account is not this user's");
        p.copy_root = root;
        r = reach_espeak_data("kokoro_tts", dir, p);
        EXPECT(r.error.empty() && r.folder.parent_path().parent_path() == top(root, real.user, 2) && entries(top(root, real.user)) == 0,
               "a squatted Sokuji-<SID> owned by another SID is refused and Sokuji-<SID>-2 is used");
    } else {
        std::printf("test_tts_request: a folder owned by another account needs an elevated process to make; checked for another SID above\n");
    }

    // A junction in its place, which any user may make: refused, Sokuji-<SID>-2 used, nothing written behind it.
    root = base / "junction";
    fs::create_directories(root);
    const fs::path behind = base / "behind";
    fs::create_directories(behind);
    const std::wstring mklink = L"mklink /J \"" + top(root, real.user).native() + L"\" \"" + behind.native() + L"\" >nul";
    _wsystem(mklink.c_str());
    const DWORD attributes = GetFileAttributesW(top(root, real.user).c_str());
    EXPECT(attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_REPARSE_POINT), "made a junction");
    EXPECT(real.distrust(top(root, real.user), real.user, true).find("reparse point") != std::string::npos, "a junction is not trusted");
    p.copy_root = root;
    r = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(r.error.empty() && r.folder.parent_path().parent_path() == top(root, real.user, 2) && entries(behind) == 0,
           "a junction in place of Sokuji-<SID> is refused and Sokuji-<SID>-2 is used");

    // One that Everyone may write in is not reused: Sokuji-<SID>-2, made this user's alone.
    root = base / "wide";
    fs::create_directories(root);
    const fs::path loose = top(root, real.user);
    EXPECT(make_dir_sddl(loose, L"O:" + me + L"D:P(A;OICI;FA;;;WD)(A;OICI;FA;;;" + me + L")"), "made a folder Everyone may write in");
    EXPECT(real.distrust(loose, real.user, true).find("S-1-1-0") != std::string::npos, "a folder Everyone may write in is not this user's alone");
    p.copy_root = root;
    r = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(r.error.empty() && r.folder.parent_path().parent_path() == top(root, real.user, 2) && entries(loose) == 0,
           "a Sokuji-<SID> with a wider DACL is not reused");
    if (r.error.empty()) {
        EXPECT(real.distrust(top(root, real.user, 2), real.user, true).empty(), "the fresh Sokuji-<SID>-2 is this user's alone");
        expect_reaches(r, r.folder.u8string(), data, "the copy in the fresh folder is reached by both readers");
    } else {
        std::printf("test_tts_request: %s\n", r.error.c_str());
    }
}
#endif

// Every language each batch-1 card lists plans without an error (Review Focus 1).
// Supertonic's text front end (audio.cpp supertonic/tokenizer_text.cpp) maps the curly quotes but not the low or
// angle ones, and throws on any codepoint it lacks: German, Czech or Polish text quoted „so“ failed outright.
static void supertonic_quotes() {
    const FamilyInfo &s = fam("supertonic");
    EXPECT(prepare_text(s, "\xE2\x80\x9EHallo\xE2\x80\x9C, sagte er.") == "\"Hallo\xE2\x80\x9C, sagte er.", "supertonic low double quote");
    EXPECT(prepare_text(s, "\xC2\xAB" "Bonjour" "\xC2\xBB" " " "\xE2\x80\x9A" "ja" "\xE2\x80\x98" " " "\xE2\x80\xB9" "x" "\xE2\x80\xBA")
               == "\"Bonjour\" 'ja" "\xE2\x80\x98" " 'x'", "supertonic angle and low single quotes");
    EXPECT(prepare_text(s, "plain") == "plain", "supertonic plain text unchanged");
    EXPECT(prepare_text(fam("moss_tts_nano"), "\xE2\x80\x9EHallo\xE2\x80\x9C") == "\xE2\x80\x9EHallo\xE2\x80\x9C", "other families keep their text");
}

static void every_card_language_maps() {
    struct Card { const char *family; std::vector<const char *> langs; bool clip; };
    const Card cards[] = {
        {"ming3_tts", {"zh", "en", "ja", "ko", "de", "fr", "es"}, false},
        {"m5_tts_voiceclone", {"zh", "yue", "en", "de", "fr", "ja", "ko"}, true},
        {"m5_tts_customvoice", {"zh", "yue", "en", "de", "fr", "ja", "ko"}, false},
        {"cosyvoice3", {"zh", "en", "ja", "ko", "de", "es", "fr", "it", "ru", "yue"}, true},
        {"zonos3", {"en", "fr", "de", "es", "it", "pt", "ja", "zh", "ko"}, false},
        {"audio8_tts", {"yue", "zh", "nl", "en", "fr", "de", "it", "ja", "ko", "pl", "es"}, false},
        {"fireredtts3_base", {"zh", "en", "yue", "ja", "ko", "es", "fr", "ru", "ar", "tr", "id", "pt", "it", "nl", "vi", "de", "uk", "th", "pl", "ro", "el", "cs", "fi", "hi"}, true},
        {"fireredtts3_instruct", {"zh", "en", "yue", "ja", "ko", "es", "fr", "ru", "ar", "tr", "id", "pt", "it", "nl", "vi", "de", "uk", "th", "pl", "ro", "el", "cs", "fi", "hi"}, true},
        {"lfm3_audio", {"en", "ar", "da", "de", "el", "es", "fi", "fr", "he", "it", "ja", "ko", "nl", "pl", "pt", "sv", "tr", "zh"}, false},
        // batch 2
        {"chatterbox", {"ar", "da", "de", "el", "en", "es", "fi", "fr", "hi", "it", "ko", "ms", "nl", "no", "pl", "pt", "sv", "sw", "tr"}, true},
        {"magpie_tts", {"ar", "de", "en", "es", "fr", "hi", "it", "ko", "pt", "vi", "zh"}, false},
        {"kokoro_tts", {"en", "es", "fr", "hi", "it", "pt", "zh"}, false},
        {"miotts", {"en", "ja"}, true},
        {"dots_tts_soar", {"ar", "yue", "zh", "cs", "nl", "en", "fi", "fr", "de", "el", "hi", "id", "it", "ja", "ko", "pl", "pt", "ro", "ru", "es", "th", "tr", "uk", "vi"}, true},
        {"dots_tts_mf", {"ar", "yue", "zh", "cs", "nl", "en", "fi", "fr", "de", "el", "hi", "id", "it", "ja", "ko", "pl", "pt", "ro", "ru", "es", "th", "tr", "uk", "vi"}, true},
        {"vibevoice", {"en", "zh"}, false},
        {"vibevoice_7b", {"en", "zh"}, false},
        {"voxmel_tts", {"en", "zh"}, false},
        {"plapre", {"da"}, false},
        {"lfm2_audio_en", {"en"}, false},
        {"lfm2_audio_ja", {"ja"}, false},
        {"glm_tts", {"zh", "en"}, true},
        {"kitten_tts2", {"en", "ar", "zh", "fr", "de", "hi", "it", "pt", "ru", "es", "nl", "id", "ja", "ko", "pl", "tr"}, false},
        {"neutts", {"en"}, false},
    };
    for (const Card &c : cards)
        for (const char *l : c.langs) {
            const RequestPlan p = plan_request(fam(c.family), c.clip ? with_clip(l, "ref") : in(l));
            if (!p.error.empty()) { std::printf("FAIL: %s cannot speak %s: %s\n", c.family, l, p.error.c_str()); ++failures; }
        }
}

int main() {
    existing_families();
    ming3();
    m5();
    cosyvoice3();
    zonos3();
    audio8();
    fireredtts3();
    lfm3();
    chatterbox();
    magpie();
    kokoro();
    miotts();
    dots();
    vibevoice();
    voxmel();
    plapre();
    lfm2();
    glm();
    kitten();
    neutts();
    load_companions();
    espeak_beside_library();
    espeak_short_name();
    espeak_copy();
    espeak_copy_trust();
    espeak_copy_collision();
#if defined(_WIN32)
    espeak_windows_copy();
    espeak_windows_trust();
#endif
    every_card_language_maps();
    supertonic_quotes();
    if (failures) { std::printf("test_tts_request: %d failure(s)\n", failures); return 1; }
    std::printf("test_tts_request: ok\n");
    return 0;
}
