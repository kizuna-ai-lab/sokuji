// sk_tts_request: every per-family difference in what sk_tts_synth sends audio.cpp, checked without a
// model. The existing nine families' cases pin today's behaviour; the batch-1 families' values come
// from work/native-ggml1/batch1-facts.md (one section per family, file:line citations there).
#include "sk_tts_request.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <climits>   // PATH_MAX
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <stdexcept>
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
#  include <sys/types.h>
#  include <sys/stat.h>   // _stat64, the CRT's narrow stat eSpeak-ng opens its data with
#  include <clocale>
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

// The caller's fresh seed draw in every plan below (sk_tts_synth draws one per request); no plan fixes a seed unless it
// says so (seeds()).
static constexpr uint32_t kDraw = 987654321u;
static const char *const kDrawText = "987654321";

static RequestInputs in(const char *language) {
    RequestInputs r{};
    r.language = language;
    r.speed = 1.0f;
    r.random_seed = kDraw;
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
    // qwen3_tts: the target language reaches the talker as its base ISO code when audio.cpp v0.9.6 maps that code to one of
    // the talker's names (qwen3_tts/talker.cpp:558-574: zh en ja ko de fr ru pt es it), else "auto" (the talker throws for
    // any other name). With "auto", a clone speaking another language than its clip's took the clip's accent (task #215:
    // mean CER 21 % with "auto", 6 % with the target language). It samples as audio.cpp does (greedy decoding ran on past
    // the text: 141 characters became 19.8 s of audio instead of 9.9 s on the official CLI), with a seed of its own
    // (seeds()); its length is bounded by its text (qwen3_bound).
    RequestPlan p = plan_request(fam("qwen3_tts"), in("en"));
    EXPECT(p.error.empty() && p.text_language == "en", "qwen3 language en");
    const std::pair<const char *, const char *> qwen3_languages[] = {
        {"zh", "zh"}, {"zh-TW", "zh"}, {"zh_CN", "zh"}, {"ZH-Hant", "zh"}, {"ja", "ja"}, {"ko", "ko"}, {"de", "de"},
        {"fr", "fr"}, {"ru", "ru"}, {"pt", "pt"}, {"pt-BR", "pt"}, {"es", "es"}, {"es-419", "es"}, {"it", "it"},
        {"en-GB", "en"}, {"th", "auto"}, {"", "auto"}, {"auto", "auto"}, {"yue", "auto"}, {"chinese", "auto"}, {"z", "auto"}};
    for (const auto &[language, want] : qwen3_languages) {
        const RequestPlan q = plan_request(fam("qwen3_tts"), with_clip(language, "ref"));
        if (!q.error.empty() || q.text_language != want) {
            std::printf("FAIL qwen3 language '%s': '%s' (%s), want '%s'\n", language, q.text_language.c_str(), q.error.c_str(), want);
            ++failures;
        }
    }
    EXPECT(p.options.size() == 1 && has(p, "max_tokens"), "qwen3 samples by its own default: its length bound only");
    EXPECT(!has(plan_request(fam("index_tts2"), in("en")), "do_sample"), "index_tts2 samples by its own default");
    p = plan_request(fam("qwen3_tts"), with_clip("ja", "hello"));
    EXPECT(p.send_clip && opt(p, "reference_text") == "hello", "qwen3 clip + transcript");

    // irodori_tts: strict — language option "ja", nothing else, even with a transcript.
    p = plan_request(fam("irodori_tts"), with_clip("ja", "こんにちは"));
    EXPECT(p.options.size() == 1 && opt(p, "language") == "ja", "irodori options");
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
    EXPECT(p.error.empty() && !has(p, "do_sample") && opt(p, "seed") == kDrawText, "ming3 options");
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
    EXPECT(p.send_clip && !has(p, "reference_text") && !has(p, "do_sample") && !has(p, "seed"), "zonos3 never sends a transcript");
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
    // Chatterbox draws its own seed at each prepare (session.cpp:65-66) and samples by its own default.
    EXPECT(p.options.empty(), "chatterbox options: none");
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
    EXPECT(p.error.empty() && !p.send_clip && p.options.size() == 1 && opt(p, "seed") == kDrawText, "magpie drops a clip; seed only");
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
    EXPECT(p.options.empty(), "miotts options: none, it samples with a seed of its own");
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
    EXPECT(p.error.empty() && p.options.empty(), "voxmel bare: no options");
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
    EXPECT(p.error.empty() && opt(p, "reference_text") == "ref" && opt(p, "seed") == kDrawText && !has(p, "do_sample"), "glm clip + transcript");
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
    // It draws its own seed (session.cpp:201-205); its S3Gen decoder would read 0 as "pick a random one" anyway.
    EXPECT(!has(plan_request(f, in("en")), "seed") && !has(plan_request(f, in("en")), "do_sample"), "kitten no seed, no do_sample");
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

// What sk_tts_load hands plan_session: the path it was given, the library's own folder, sk_tts_options.language.
static SessionInputs session(const fs::path &model, const fs::path &lib = {}, const char *language = "") {
    return SessionInputs{model, lib, language};
}

static void load_companions() {
    const FamilyInfo &mio = fam("miotts");
    fs::path root = scratch("mio_sibling");
    touch(root / "MioTTS-1.7B-GGUF" / "m.gguf");
    touch(root / "MioCodec-25Hz-44.1kHz-v2-GGUF" / "miocodec-25hz-44khz-v2-q8_0.gguf");
    SessionPlan s = plan_session(mio, session(root / "MioTTS-1.7B-GGUF" / "m.gguf"));
    EXPECT(s.error.empty() && fs::path(s.options["miotts.codec_model_path"]) ==
           root / "MioCodec-25Hz-44.1kHz-v2-GGUF" / "miocodec-25hz-44khz-v2-q8_0.gguf", "miotts codec in the sibling folder");
    touch(root / "MioTTS-1.7B-GGUF" / "miocodec-25hz-44khz-v2-f16.gguf");
    touch(root / "MioTTS-1.7B-GGUF" / "miocodec-25hz-44khz-v2-q8_0.gguf");
    s = plan_session(mio, session(root / "MioTTS-1.7B-GGUF" / "m.gguf"));
    EXPECT(fs::path(s.options["miotts.codec_model_path"]) == root / "MioTTS-1.7B-GGUF" / "miocodec-25hz-44khz-v2-q8_0.gguf",
           "miotts codec beside the model wins, q8_0 preferred");
    // A model directory (the C and Python tests pass one) is searched itself, not its parent.
    root = scratch("mio_dir");
    touch(root / "miotts-1.7b" / "miotts-1.7b-q8_0.gguf");
    touch(root / "miotts-1.7b" / "miocodec-25hz-44khz-v2-q8_0.gguf");
    s = plan_session(mio, session(root / "miotts-1.7b"));
    EXPECT(fs::path(s.options["miotts.codec_model_path"]) == root / "miotts-1.7b" / "miocodec-25hz-44khz-v2-q8_0.gguf",
           "miotts codec inside a model directory");
    root = scratch("mio_none");
    touch(root / "MioTTS-1.7B-GGUF" / "m.gguf");
    s = plan_session(mio, session(root / "MioTTS-1.7B-GGUF" / "m.gguf"));
    EXPECT(s.error.find("MioCodec") != std::string::npos && s.options.empty(), "miotts without its codec is refused (Review Focus 4)");
    EXPECT(plan_session(fam("kokoro_tts"), session(root / "x.gguf")).options.empty() && plan_session(fam("kokoro_tts"), session(root / "x.gguf")).error.empty(), "kokoro session plan is empty");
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
// belongs to the user it was made for, `foreign` folders belong to someone else, `shared` ones let others write in them and
// `unholdable` ones cannot be held (another program has them open to delete or rename). Records what was checked, what was
// made and what was held.
static const std::string kUser = "S-1-5-21-1-2-3-1001", kOther = "S-1-5-21-1-2-3-1002";
struct Trust {
    std::mutex m;
    std::set<fs::path> foreign, shared, unholdable;
    std::map<fs::path, std::string> owner;
    std::vector<fs::path> asked, made, held;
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
    p.pin = [trust, check = p.distrust](const fs::path &dir, const std::string &user) -> std::string {
        {
            std::lock_guard<std::mutex> lock(trust->m);
            trust->held.push_back(dir);
            if (trust->unholdable.count(dir)) return "Windows cannot hold it (error 32)";
        }
        return check(dir, user, true);
    };
    p.set_variable = this_platform().set_variable;
    return p;
}
// A user's own folder under %ProgramData% (copy_root): Sokuji-<SID>, then Sokuji-<SID>-2 ... -9.
static fs::path top(const fs::path &root, const std::string &user, int k = 1) {
    return root / ("Sokuji-" + user + (k > 1 ? "-" + std::to_string(k) : ""));
}

// Both readers of the folder a Kokoro load hands audio.cpp, `value` being AUDIOCPP_ESPEAK_DATA. audio.cpp: u8path(value)
// is that folder, named espeak-ng-data (espeak_phonemizer.cpp:159-164), holding the library's data (the folder itself, or
// a copy of it). eSpeak-ng: it gets the UTF-8 spelling of the folder's parent (espeak_phonemizer.cpp:105-107), finds
// <parent>/espeak-ng-data with the CRT's narrow stat (speech.c:247-259, common.c:43-48) and lists the voices in it with
// FindFirstFileA (voices.c:1188-1215). On Windows both of those very calls are made here on that spelling.
static void expect_reaches(const EspeakReach &r, const std::string &value, const fs::path &data, const char *what) {
    std::error_code ec;
    const fs::path got = fs::u8path(value);
    EXPECT(r.error.empty() && !value.empty() && fs::equivalent(got, r.folder, ec), what);
    EXPECT(r.way == EspeakWay::Copy ? same_tree(data, got) : fs::equivalent(got, data, ec), "the folder holds the library's eSpeak data");
    EXPECT(got.filename() == "espeak-ng-data", "the eSpeak data folder keeps its name, espeak-ng-data");
#if defined(_WIN32)
    const std::string home = fs::absolute(got).lexically_normal().parent_path().u8string() + "/espeak-ng-data";   // path_home
    struct _stat64 st{};
    EXPECT(_stat64(home.c_str(), &st) == 0 && (st.st_mode & _S_IFDIR) != 0, "eSpeak-ng's stat finds espeak-ng-data by its parent's UTF-8 spelling");
    WIN32_FIND_DATAA found{};
    const HANDLE listing = FindFirstFileA((home + "\\*").c_str(), &found);
    EXPECT(listing != INVALID_HANDLE_VALUE, "eSpeak-ng's FindFirstFileA lists espeak-ng-data by its parent's UTF-8 spelling");
    if (listing != INVALID_HANDLE_VALUE) FindClose(listing);
#endif
}

#if defined(_WIN32)
// What Windows itself gives as `dir`'s 8.3 spelling (dir when it has none).
static fs::path windows_short_name(const fs::path &dir) {
    const DWORD need = GetShortPathNameW(dir.c_str(), nullptr, 0);
    if (need == 0) return dir;
    std::wstring out(need, L'\0');
    const DWORD got = GetShortPathNameW(dir.c_str(), &out[0], need);
    if (got == 0 || got >= need) return dir;
    out.resize(got);
    return fs::path(out);
}
#endif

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
#if defined(_WIN32)
    // This machine's platform, except that the user's folder in the real %ProgramData% is checked but not held, so that
    // the test can leave nothing there (holding it is espeak_windows_pin's).
    EspeakPlatform machine = this_platform();
    machine.pin = [check = machine.distrust](const fs::path &d, const std::string &u) { return check(d, u, true); };
#else
    const EspeakPlatform machine = this_platform();
#endif
    for (const char *folder : {"espeak_lib_J\xC3\xBCrgen", "espeak_lib_\xE6\x97\xA5\xE6\x9C\xAC"}) {
        set_env(kEspeakVar, nullptr);
        const fs::path dir = scratch_u8(folder);
        const fs::path d = make_espeak_data(dir);
        r = ensure_espeak_data(dir, machine);
#if defined(_WIN32)
        // Windows' own 8.3 name for the folder, when it has an ASCII one, is the way taken (the as-is way failing).
        const fs::path short_dir = windows_short_name(dir);
        if (!machine.opens(d) && short_dir != dir && ascii(short_dir.u8string()))
            EXPECT(r.error.empty() && r.way == EspeakWay::ShortName && r.folder == short_dir / "espeak-ng-data",
                   "a non-ASCII library folder with an ASCII 8.3 name is reached by that name");
        if (r.error.empty()) {
            expect_reaches(r, espeak_var(), d, "a non-ASCII library folder's eSpeak data is reached by both readers");
            std::printf("test_tts_request: %s reached as %s (%s)\n", folder, r.folder.u8string().c_str(), describe(r.way));
            if (r.way == EspeakWay::Copy) {   // the real %ProgramData%\Sokuji-<SID>: leave no test data there
                std::error_code ec;
                fs::remove_all(r.folder.parent_path(), ec);              // this test's espeak-<stamp>
                fs::remove(r.folder.parent_path().parent_path(), ec);   // Sokuji-<SID>, only when nothing else is in it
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
    EXPECT(trust->held == std::vector<fs::path>{mine},
           "the user's folder, and only it, is held for the rest of the process, so no one can rename it away");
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

    // Someone else's, one others may write in, a link, or one that passes the check but cannot be held (another program has
    // it open to delete or rename it): left alone too, for Sokuji-<SID>-2, which is held.
    const fs::path behind = base / "behind";
    fs::create_directories(behind);
    for (int kind = 0; kind < 4; ++kind) {
        root = base / ("unusable_" + std::to_string(kind));
        fs::create_directories(root);
        const fs::path theirs = top(root, kUser);
        trust = std::make_shared<Trust>();
        if (kind == 2) {
            fs::create_directory_symlink(behind, theirs, ec);
            if (ec) continue;
        } else {
            fs::create_directories(theirs);
            (kind == 0 ? trust->foreign : kind == 1 ? trust->shared : trust->unholdable).insert(theirs);
        }
        r = reach_espeak_data("kokoro_tts", dir, modelled(unchanged, root, trust));
        EXPECT(r.error.empty() && r.folder.parent_path().parent_path() == top(root, kUser, 2) && entries(theirs) == 0 &&
                   entries(behind) == 0 && same_tree(data, r.folder) && !trust->held.empty() &&
                   trust->held.back() == top(root, kUser, 2),
               "a Sokuji-<SID> this user does not control, or cannot hold, is left alone for Sokuji-<SID>-2");
    }

    // A platform that cannot hold the user's folder makes no copy at all.
    root = base / "no_hold";
    fs::create_directories(root);
    EspeakPlatform no_hold = modelled(unchanged, root);
    no_hold.pin = nullptr;
    r = reach_espeak_data("kokoro_tts", dir, no_hold);
    EXPECT(r.folder.empty() && r.error.find(dir.u8string()) != std::string::npos && entries(root) == 0,
           "no way to hold the user's folder: no copy, and the load is refused naming the folder");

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

// distrust's verdict on an owner and a DACL (acl_distrust), the same code on every platform. Values as winnt.h has them.
constexpr uint8_t kAllowAce = 0, kDenyAce = 1, kObjectAllowAce = 5, kOici = 0x03, kIo = 0x08;
constexpr uint32_t kFullControl = 0x1F01FF, kReadExecute = 0x1200A9, kAddFile = 0x0002, kAddFolder = 0x0004, kWriteEaRight = 0x0010,
                   kDeleteChildRight = 0x0040, kWriteAttributesRight = 0x0100, kDeleteRight = 0x00010000, kWriteDacRight = 0x00040000,
                   kWriteOwnerRight = 0x00080000, kGenericAllRight = 0x10000000, kGenericWriteRight = 0x40000000;
#if defined(_WIN32)
static_assert(kAllowAce == ACCESS_ALLOWED_ACE_TYPE && kDenyAce == ACCESS_DENIED_ACE_TYPE &&
                  kObjectAllowAce == ACCESS_ALLOWED_OBJECT_ACE_TYPE && kOici == (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE) &&
                  kIo == INHERIT_ONLY_ACE && kFullControl == FILE_ALL_ACCESS && kReadExecute == (FILE_GENERIC_READ | FILE_GENERIC_EXECUTE),
              "the test's ACE values are winnt.h's");
static_assert(kAddFile == FILE_ADD_FILE && kAddFolder == FILE_ADD_SUBDIRECTORY && kWriteEaRight == FILE_WRITE_EA &&
                  kDeleteChildRight == FILE_DELETE_CHILD && kWriteAttributesRight == FILE_WRITE_ATTRIBUTES && kDeleteRight == DELETE &&
                  kWriteDacRight == WRITE_DAC && kWriteOwnerRight == WRITE_OWNER && kGenericAllRight == GENERIC_ALL &&
                  kGenericWriteRight == GENERIC_WRITE,
              "the test's access rights are winnt.h's");
#endif
static void espeak_acl() {
    const std::string system = "S-1-5-18", admins = "S-1-5-32-544", users = "S-1-5-32-545", everyone = "S-1-1-0";
    const auto ace = [](uint8_t type, uint8_t flags, uint32_t mask, const std::string &sid) {
        AccessEntry e;
        e.type = type;
        e.flags = flags;
        e.mask = mask;
        e.sid = sid;
        return e;
    };
    // make_private's DACL, which everything made in the user's folder inherits: full control for this user, SYSTEM and
    // Administrators.
    const std::vector<AccessEntry> priv = {ace(kAllowAce, kOici, kFullControl, kUser), ace(kAllowAce, kOici, kFullControl, system),
                                           ace(kAllowAce, kOici, kFullControl, admins)};
    EXPECT(acl_distrust(kUser, &priv, kUser, true).empty(), "the user's folder as make_private makes it is the user's alone");
    EXPECT(acl_distrust(kUser, &priv, kUser, false).empty() && acl_distrust(admins, &priv, kUser, false).empty(),
           "so are the folders made in it, by this user or by an elevated process (owned by Administrators)");
    EXPECT(acl_distrust(admins, &priv, kUser, true).find("owned by " + admins) != std::string::npos,
           "the user's folder must be owned by the user itself");
    EXPECT(acl_distrust(kOther, &priv, kUser, false).find("owned by " + kOther) != std::string::npos,
           "a folder below it owned by another account is refused");
    EXPECT(acl_distrust(kUser, nullptr, kUser, false).find("no DACL") != std::string::npos, "a folder with no DACL is refused");
    const std::vector<AccessEntry> system_only = {ace(kAllowAce, kOici, kFullControl, system)};
    EXPECT(!acl_distrust("", &system_only, "", true).empty() && !acl_distrust("", &system_only, "", false).empty(),
           "an owner Windows cannot name is never this user, even when the user's SID is unknown too");

    // Others may read, and an entry that denies only takes rights away.
    std::vector<AccessEntry> readable = priv;
    readable.push_back(ace(kAllowAce, kOici, kReadExecute, users));
    readable.push_back(ace(kDenyAce, 0, kFullControl, everyone));
    EXPECT(acl_distrust(kUser, &readable, kUser, true).empty() && acl_distrust(kUser, &readable, kUser, false).empty(),
           "others may read, and denials are ignored");

    // eSpeak-ng parses every file in voices/ and lang/ (voices.c:1188-1215), so below the user's folder too no one else may
    // add a file or folder, write, delete, rename or change permissions.
    const std::pair<uint32_t, const char *> rights[] = {
        {kAddFile, "add a file"}, {kAddFolder, "add a folder"}, {kWriteEaRight, "write extended attributes"},
        {kWriteAttributesRight, "write attributes"}, {kDeleteChildRight, "delete what is in it"}, {kDeleteRight, "delete it"},
        {kWriteDacRight, "change its permissions"}, {kWriteOwnerRight, "take it over"}, {kGenericWriteRight, "write (generic)"},
        {kGenericAllRight, "do anything (generic)"}};
    for (const auto &[right, name] : rights)
        for (const bool own : {true, false}) {
            std::vector<AccessEntry> loose = priv;
            loose.push_back(ace(kAllowAce, 0, right, users));
            const std::string what = std::string("another account that may ") + name + " is refused " +
                                     (own ? "on the user's folder" : "below it");
            EXPECT(acl_distrust(kUser, &loose, kUser, own).find(users) != std::string::npos, what.c_str());
        }
    // An inherit-only entry is not the folder's own, but every file and folder later made in it gets it.
    for (const bool own : {true, false}) {
        std::vector<AccessEntry> later = priv;
        later.push_back(ace(kAllowAce, kOici | kIo, kFullControl, everyone));
        EXPECT(acl_distrust(kUser, &later, kUser, own).find(everyone) != std::string::npos,
               own ? "an inherit-only entry counts on the user's folder" : "an inherit-only entry counts below the user's folder too");
    }
    // An entry of a kind the check does not read (an object ACE) refuses the folder.
    std::vector<AccessEntry> odd = priv;
    odd.push_back(ace(kObjectAllowAce, 0, 0, ""));
    EXPECT(acl_distrust(kUser, &odd, kUser, false).find("kind") != std::string::npos, "an ACE kind the check does not read is refused");
}

// A file another program holds for a moment, as a virus scanner does with a fresh one: it cannot be read meanwhile.
// POSIX: no permissions (root reads it anyway: then not checked); Windows: opened with no sharing.
struct HeldFile {
    fs::path file;
#if defined(_WIN32)
    HANDLE h = INVALID_HANDLE_VALUE;
#endif
    bool hold() {   // true when the file now cannot be read
#if defined(_WIN32)
        h = CreateFileW(file.c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (h == INVALID_HANDLE_VALUE) return false;
#else
        std::error_code ec;
        fs::permissions(file, fs::perms::none, ec);
        if (ec) return false;
#endif
        return !std::ifstream(file, std::ios::binary);
    }
    void release() {
#if defined(_WIN32)
        if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
        h = INVALID_HANDLE_VALUE;
#else
        std::error_code ec;
        fs::permissions(file, fs::perms::owner_read | fs::perms::owner_write, ec);
#endif
    }
};

// A whole copy that cannot be read for a while is not a damaged one: another of the user's processes may be using it.
static void espeak_copy_unreadable() {
    if (!ascii_scratch("a copy that cannot be read for a while")) return;
    const fs::path dir = scratch_u8("espeak_unread_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);
    const fs::path root = scratch("espeak_unread_root");
    const EspeakPlatform p = modelled(unchanged, root);
    EspeakReach r = reach_espeak_data("kokoro_tts", dir, p);
    const fs::path copy = r.folder;
    EXPECT(r.error.empty() && same_tree(data, copy), "the copy is made");
    if (!r.error.empty()) return;
    const fs::file_time_type old = fs::last_write_time(copy / "phondata") - std::chrono::hours(48);
    fs::last_write_time(copy / "phondata", old);
    HeldFile held{copy / "phontab"};
    if (!held.hold()) {
        held.release();
        std::printf("test_tts_request: a held file can still be read here: the unreadable copy not checked\n");
        return;
    }
    // For a moment: read again once it can be, and reused as it is.
    std::thread later([&held] {
        std::this_thread::sleep_for(std::chrono::milliseconds(200));
        held.release();
    });
    r = reach_espeak_data("kokoro_tts", dir, p);
    later.join();
    EXPECT(r.error.empty() && r.folder == copy && fs::last_write_time(copy / "phondata") == old && same_tree(data, copy) &&
               entries(top(root, kUser)) == 1,
           "a copy that cannot be read for a moment is read again, not replaced");
    // For good: the load is refused, naming the copy, and the copy is left as it is.
    if (held.hold()) {
        r = reach_espeak_data("kokoro_tts", dir, p);
        held.release();
        EXPECT(r.folder.empty() && r.error.find(copy.u8string()) != std::string::npos && fs::last_write_time(copy / "phondata") == old &&
                   same_tree(data, copy) && entries(top(root, kUser)) == 1,
               "a copy that cannot be read is never deleted: the load is refused, naming it");
    }
}

// AUDIOCPP_ESPEAK_DATA is how audio.cpp finds the folder: when the C runtime will not set it, the load is refused instead
// of leaving Kokoro to audio.cpp's own lookup.
static void espeak_variable() {
    if (!ascii_scratch("setting AUDIOCPP_ESPEAK_DATA")) return;
    set_env(kEspeakVar, nullptr);
    const fs::path lib = scratch("espeak_var_lib");
    const fs::path data = make_espeak_data(lib);
    EspeakPlatform p = modelled(unchanged, {});
    std::vector<std::string> told;
    p.set_variable = [&told](const std::string &utf8) {
        told.push_back(utf8);
        return false;
    };
    const EspeakReach r = ensure_espeak_data(lib, p);
    EXPECT(told == std::vector<std::string>{data.u8string()}, "the variable is set through the platform, to the folder in UTF-8");
    EXPECT(r.folder.empty() && r.error.find(kEspeakVar) != std::string::npos && r.error.find(data.u8string()) != std::string::npos &&
               espeak_var().empty(),
           "a variable the C runtime refuses to set refuses the load, naming it and the folder");
    set_env(kEspeakVar, nullptr);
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
    int row = 0;
    for (const char *folder : {"espeak_win_J\xC3\xBCrgen", "espeak_win_\xE6\x97\xA5\xE6\x9C\xAC"}) {
        const fs::path dir = scratch_u8(folder);
        const fs::path data = make_espeak_data(dir);
        EspeakPlatform no_short = real;
        no_short.short_name = unchanged;
        // Stands for %ProgramData%; one per row, as the Sokuji-<SID> a row holds cannot be removed by the next.
        no_short.copy_root = scratch(("espeak_win_root_" + std::to_string(row++)).c_str());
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

    // An espeak-ng-data in which someone else may add a file (eSpeak-ng parses every file in voices/ and lang/), or with an
    // inherit-only entry for someone else, which every file and folder made in it gets: refused, and left as it is.
    int n = 0;
    for (const wchar_t *extra : {L"(A;;0x2;;;WD)", L"(A;OICIIO;FA;;;WD)"}) {
        root = base / ("loose_data_" + std::to_string(n++));
        fs::create_directories(root);
        p.copy_root = root;
        r = reach_espeak_data("kokoro_tts", dir, p);
        if (!r.error.empty()) {
            std::printf("test_tts_request: %s\n", r.error.c_str());
            continue;
        }
        const fs::path target = r.folder;
        fs::remove_all(target, ec);
        EXPECT(make_dir_sddl(target, L"O:" + me + L"D:P(A;OICI;FA;;;" + me + L")" + extra), "made an espeak-ng-data with one entry more");
        fs::copy(data, target, fs::copy_options::recursive, ec);
        r = reach_espeak_data("kokoro_tts", dir, p);
        EXPECT(r.folder.empty() && r.error.find("S-1-1-0") != std::string::npos && same_tree(data, target),
               "an espeak-ng-data others may add to, now or by inheritance, is refused and left as it is");
    }
}

// The user's folder stays held while eSpeak-ng may read below it (EspeakPlatform::pin): no one can rename or delete it,
// whatever %ProgramData%'s permissions let other accounts do, and the work inside it goes on.
static void espeak_windows_pin() {
    if (!ascii_scratch("the held folder")) return;
    const EspeakPlatform real = this_platform();
    const fs::path dir = scratch_u8("espeak_wpin_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);
    const fs::path root = scratch("espeak_wpin");   // stands for %ProgramData%
    EspeakPlatform p = real;
    p.opens = ascii_parent;   // eSpeak-ng's reader modelled, so the copy is reached on any code page
    p.short_name = unchanged;
    p.copy_root = root;
    EspeakReach r = reach_espeak_data("kokoro_tts", dir, p);
    const fs::path mine = top(root, real.user);
    EXPECT(r.error.empty() && r.folder.parent_path().parent_path() == mine, "the copy is made in Sokuji-<SID>");
    if (!r.error.empty()) {
        std::printf("test_tts_request: %s\n", r.error.c_str());
        return;
    }

    // What another account with delete-child rights on %ProgramData% could do before, and now no one can, this user
    // included: rename the folder away (to put its own in its place) or delete it.
    const fs::path away = root / "renamed";
    const bool renamed = MoveFileExW(mine.c_str(), away.c_str(), 0) != 0;
    const DWORD rename_error = renamed ? ERROR_SUCCESS : GetLastError();
    EXPECT(!renamed && fs::is_directory(mine), "no one can rename the user's folder while it is held, not even this user");
    if (renamed) MoveFileExW(away.c_str(), mine.c_str(), 0);
    else std::printf("test_tts_request: renaming the held Sokuji-<SID>: error %lu\n", static_cast<unsigned long>(rename_error));
    std::error_code ec;
    const fs::path empty = root / "empty";
    EXPECT(real.make_private(empty, real.user, ec) && real.pin(empty, real.user).empty(), "a folder of this user's alone is held");
    EXPECT(!RemoveDirectoryW(empty.c_str()) && fs::is_directory(empty), "a held folder cannot be deleted, even empty");
    // Another of this user's processes holds and checks it as this one does, at the same time: the same access (with
    // FILE_TRAVERSE, so that Windows checks this open's sharing against the hold's) and the same sharing.
    const HANDLE second = CreateFileW(mine.c_str(), FILE_TRAVERSE | SYNCHRONIZE | READ_CONTROL | FILE_READ_ATTRIBUTES,
                                      FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
                                      FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    EXPECT(second != INVALID_HANDLE_VALUE, "another process can hold the user's folder while this one does");
    if (second != INVALID_HANDLE_VALUE) CloseHandle(second);
    EXPECT(real.distrust(mine, real.user, true).empty(), "and check it");

    // The work inside it goes on meanwhile: a damaged copy is deleted, copied again and renamed into place...
    fs::remove(r.folder / "phontab");
    r = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(r.error.empty() && same_tree(data, r.folder) && entries(mine) == 1, "a damaged copy in the held folder is replaced");
    // ...a newer version gets a copy of its own beside it...
    write(data / "phontab", "phontab v2");
    const EspeakReach newer = reach_espeak_data("kokoro_tts", dir, p);
    EXPECT(newer.error.empty() && newer.folder != r.folder && same_tree(data, newer.folder) && entries(mine) == 2,
           "a newer version is copied into the held folder");
    if (newer.error.empty()) expect_reaches(newer, newer.folder.u8string(), data, "the copy in the held folder is reached by both readers");
    // ...and later loads keep the one hold instead of opening another handle each time.
    DWORD before = 0, after = 0;
    GetProcessHandleCount(GetCurrentProcess(), &before);
    for (int i = 0; i < 8; ++i) reach_espeak_data("kokoro_tts", dir, p);
    GetProcessHandleCount(GetCurrentProcess(), &after);
    EXPECT(after < before + 8, "later loads reuse the hold on the user's folder");
    if (after >= before + 8) std::printf("test_tts_request: handles %lu before 8 loads, %lu after\n", before, after);
}

// A host that runs setlocale(LC_ALL, ".UTF8") makes the CRT's stat read UTF-8, while eSpeak-ng still lists its voices with
// FindFirstFileA, which reads the file APIs' code page whatever the CRT locale (voices.c:1188-1215). A non-ASCII folder as
// it is is then not enough, and whichever way is taken both of eSpeak-ng's real readers must reach the data.
static void espeak_windows_utf8_locale() {
    const char *was = std::setlocale(LC_ALL, nullptr);
    const std::string before = was ? was : "C";
    if (!std::setlocale(LC_ALL, ".UTF8")) {
        std::printf("test_tts_request: this C runtime has no UTF-8 locale: the UTF-8 locale not checked\n");
        return;
    }
    const fs::path dir = scratch_u8("espeak_wlocale_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);
    EspeakPlatform p = this_platform();
    p.copy_root = scratch("espeak_wlocale_root");   // stands for %ProgramData%
    const UINT file_code_page = AreFileApisANSI() ? GetACP() : GetOEMCP();
    if (file_code_page != CP_UTF8)
        EXPECT(!p.opens(data), "under a UTF-8 CRT locale and another file code page, a non-ASCII folder is not used as it is");
    const EspeakReach r = reach_espeak_data("kokoro_tts", dir, p);
    std::printf("test_tts_request: under a UTF-8 CRT locale (file code page %u): %s\n", file_code_page,
                r.error.empty() ? describe(r.way) : r.error.c_str());
    if (r.error.empty()) expect_reaches(r, r.folder.u8string(), data, "under a UTF-8 CRT locale both of eSpeak-ng's readers reach the data");
    std::setlocale(LC_ALL, before.c_str());
}
#endif

// Load-time plans for batch 3 (plan Task 2). kitten_tts, inflect_v2, piper_tts and sanotts never read AUDIOCPP_ESPEAK_DATA:
// each builds its eSpeak path from the session option <engine_family>.espeak_data_path, with std::filesystem::path(std::string)
// (kitten_tts/session.cpp:30-33; batch3-facts-a, cross-family eSpeak note). The option is the folder reach_espeak_data
// chooses, the one Kokoro gets: as it is, by the library folder's 8.3 short name, or a private copy; or the load is refused.
static std::string sopt(const SessionPlan &s, const std::string &k) { auto it = s.options.find(k); return it == s.options.end() ? "" : it->second; }
// Every reader of an espeak_data_path value `value`, `r` being what reach_espeak_data chose for the same library folder: the
// family's session makes std::filesystem::path(value), a narrow string that Windows reads in its code page, which must be
// exactly that folder; then audio.cpp and eSpeak-ng's own readers, as for Kokoro (expect_reaches, which on Windows makes
// eSpeak-ng's own stat and FindFirstFileA calls on the parent's UTF-8 spelling).
static void expect_option_reaches(const EspeakReach &r, const std::string &value, const fs::path &data, const char *what) {
    EXPECT(r.error.empty() && value == r.folder.u8string(), what);
    expect_reaches(r, value, data, "the family's eSpeak data is reached by audio.cpp and eSpeak-ng");
    EXPECT(fs::path(value).native() == r.folder.native(), "the family's std::filesystem::path(value) is exactly that folder");
}
struct EspeakRow { const char *name; const char *key; };
static const EspeakRow kEspeakRows[] = {{"kitten_tts", "kitten_tts.espeak_data_path"}, {"inflect_v2", "inflect_v2.espeak_data_path"},
                                        {"piper_tts", "piper_tts.espeak_data_path"}, {"sanotts_nano", "sanotts.espeak_data_path"},
                                        {"sanotts_piperlite", "sanotts.espeak_data_path"},
                                        {"zipvoice", "zipvoice.espeak_data_path"},
                                        {"kitten_tts_mini2", "kitten_tts.espeak_data_path"}, {"kale_tts", "kale_tts.espeak_data_path"}};   // batch 4: lazy phonemizer, so refused at load
// What sk_tts_load hands plan_session for a library in `lib`, with a voice language every row takes (sanotts needs one).
static SessionPlan plan_espeak(const EspeakRow &row, const fs::path &lib, const EspeakPlatform *platform = nullptr) {
    return plan_session(fam(row.name), session(lib / "m.gguf", lib, "de"), platform);
}

static void batch3_session_plans() {
    set_env(kEspeakVar, nullptr);
    const fs::path lib = scratch("b3_espeak_lib");
    const fs::path data = make_espeak_data(lib);
    const fs::path none = scratch("b3_espeak_none");
    const fs::path model = lib / "m.gguf";   // never read by these rows
#if defined(_WIN32)
    // This machine's platform, except that a copy in the real %ProgramData% is checked but not held, so that the test can
    // leave nothing there (as in espeak_beside_library; holding it is espeak_windows_pin's).
    EspeakPlatform machine = this_platform();
    machine.pin = [check = machine.distrust](const fs::path &d, const std::string &u) { return check(d, u, true); };
#else
    const EspeakPlatform machine = this_platform();
#endif
    const auto leave_nothing = [](const EspeakReach &r) {   // the real %ProgramData%\Sokuji-<SID>: no test data left there
        if (r.way != EspeakWay::Copy || r.folder.empty()) return;
        std::error_code ec;
        fs::remove_all(r.folder.parent_path(), ec);              // espeak-<stamp>
        fs::remove(r.folder.parent_path().parent_path(), ec);   // Sokuji-<SID>, only when nothing else is in it
    };
    // The user's AUDIOCPP_ESPEAK_DATA is Kokoro's alone: with it set, kitten_tts's option is still the folder
    // reach_espeak_data chooses for the library folder `folder` on `platform` (the data as it is, its short name or a private
    // copy), reaching `folder`'s data `d`. Returns that choice.
    const auto keeps_own_data = [&model](const fs::path &folder, const fs::path &d, const EspeakPlatform &platform) {
        set_env(kEspeakVar, "/elsewhere");
        const std::string got = sopt(plan_session(fam("kitten_tts"), session(model, folder), &platform), "kitten_tts.espeak_data_path");
        const EspeakReach r = reach_espeak_data("kitten_tts", folder, platform);
        set_env(kEspeakVar, nullptr);
        EXPECT(!got.empty() && got != "/elsewhere", "AUDIOCPP_ESPEAK_DATA does not move kitten_tts's eSpeak data");
        expect_option_reaches(r, got, d, "with AUDIOCPP_ESPEAK_DATA set, kitten_tts's option is the folder reach_espeak_data chose");
        return r;
    };

    // This machine, an ASCII library folder: the library's own data as it is, and no note.
    for (const EspeakRow &row : kEspeakRows) {
        SessionPlan s = plan_espeak(row, lib, &machine);
        const EspeakReach r = reach_espeak_data(row.name, lib, machine);
        EXPECT(s.error.empty() && s.options.size() == 1 && s.options.count(row.key) == 1, "an eSpeak family gets exactly its espeak_data_path");
        expect_option_reaches(r, sopt(s, row.key), data, "espeak_data_path is the folder reach_espeak_data chose");
        if (ascii(lib.u8string())) {
            EXPECT(r.way == EspeakWay::BesideLibrary && sopt(s, row.key) == data.u8string() && s.note.empty(),
                   "an ASCII library folder's data is used as it is, and nothing is noted");
            const SessionPlan by_default = plan_espeak(row, lib);   // what sk_tts_load does: no platform given
            EXPECT(by_default.error.empty() && sopt(by_default, row.key) == data.u8string(), "with no platform given, this machine's is used");
        }
        leave_nothing(r);
        s = plan_espeak(row, none, &machine);
        EXPECT(s.error == std::string(row.name) + " needs eSpeak-ng data: " + (none / "espeak-ng-data" / "phontab").u8string() + " is missing" &&
                   s.options.empty() && s.note.empty(),
               "missing eSpeak data is refused, naming the family, espeak-ng-data and phontab");
    }

    // This machine, a library folder outside the ASCII range (C:\Users\Jürgen\..., C:\Users\日本\...). POSIX: as it is.
    // Windows: whichever way reach_espeak_data takes, the option is that folder and every reader reaches it, or the load is
    // refused with reach_espeak_data's error, naming the folder; never a path that points elsewhere (Review Focus 2).
    for (const char *folder : {"espeak_lib_J\xC3\xBCrgen", "espeak_lib_\xE6\x97\xA5\xE6\x9C\xAC"}) {
        const fs::path dir = scratch_u8(folder);
        const fs::path d = make_espeak_data(dir);
        EspeakReach last;
        for (const EspeakRow &row : kEspeakRows) {
            const SessionPlan s = plan_espeak(row, dir, &machine);
            const EspeakReach r = reach_espeak_data(row.name, dir, machine);
            if (r.error.empty()) {
                EXPECT(s.error.empty() && s.options.size() == 1, "a non-ASCII library folder that reach_espeak_data reaches loads");
                expect_option_reaches(r, sopt(s, row.key), d, "a non-ASCII library folder: the option is reach_espeak_data's folder");
                EXPECT(s.note == espeak_note(row.name, r), "the way taken is noted as for Kokoro");
            } else {
                EXPECT(s.error == r.error && s.error.find(row.name) != std::string::npos && s.error.find(folder) != std::string::npos &&
                           s.options.empty(),
                       "a folder Windows offers no spelling for is refused with reach_espeak_data's error, named in UTF-8");
            }
#if !defined(_WIN32)
            EXPECT(s.error.empty() && r.way == EspeakWay::BesideLibrary && sopt(s, row.key) == d.string() && s.note.empty(),
                   "POSIX passes the folder's own bytes");
#endif
            last = r;
        }
        std::printf("test_tts_request: batch 3, %s: %s\n", folder, last.error.empty() ? describe(last.way) : last.error.c_str());
        leave_nothing(last);
    }

    // The ways reach_espeak_data takes on Windows, modelled on every platform (eSpeak-ng opens only an ASCII parent): each
    // one, and a refusal, reaches every row's session option.
    if (ascii_scratch("batch 3's eSpeak ways")) {
        const fs::path dir = scratch_u8("b3_espeak_J\xC3\xBCrgen");
        const fs::path d = make_espeak_data(dir);
        // The library folder's 8.3 short name stands for that folder: a directory symlink where the platform lets this
        // account make one, and a twin (a folder of its own holding the same data), which is what a Windows account that
        // may not make links gets. The twin is checked on every platform, the link wherever it can be made.
        struct Alias { fs::path folder; bool linked; };
        std::vector<Alias> aliases;
        {
            const fs::path link = scratch("b3_espeak_alias") / "JURGEN~1";
            std::error_code ec;
            fs::create_directory_symlink(dir, link, ec);
            if (!ec) aliases.push_back({link, true});
            const fs::path twin = scratch("b3_espeak_twin") / "JURGEN~1";
            make_espeak_data(twin);
            aliases.push_back({twin, false});
        }
        // No short name: a copy in this user's own folder under an ASCII %ProgramData% (the scratch root).
        const fs::path root = scratch("b3_espeak_root");
        const auto trust = std::make_shared<Trust>();
        const EspeakPlatform copy_way = modelled(unchanged, root, trust);
        const fs::path copy = top(root, kUser) / ("espeak-" + espeak_data_stamp(d)) / "espeak-ng-data";
        // Neither: refused. And a copy whose folders are all another account's: refused by the copy's own trust rules.
        const EspeakPlatform no_way = modelled(unchanged, {});
        const fs::path taken = scratch("b3_espeak_taken");
        const auto squatted = std::make_shared<Trust>();
        for (int k = 1; k <= 9; ++k) {
            fs::create_directories(top(taken, kUser, k));
            squatted->foreign.insert(top(taken, kUser, k));
        }
        const EspeakPlatform unsafe_way = modelled(unchanged, taken, squatted);

        for (const EspeakRow &row : kEspeakRows) {
            SessionPlan s;
            EspeakReach r;
            for (const Alias &alias : aliases) {
                std::vector<fs::path> shortened;
                const EspeakPlatform short_way =
                    modelled([&](const fs::path &x) { shortened.push_back(x); return x == dir ? alias.folder : x; }, {});
                s = plan_espeak(row, dir, &short_way);
                EXPECT(s.error.empty() && s.options.size() == 1 && sopt(s, row.key) == (alias.folder / "espeak-ng-data").u8string() &&
                           shortened == std::vector<fs::path>{dir},
                       "the library folder's 8.3 short name reaches the family's option; only the library folder is shortened");
                r = reach_espeak_data(row.name, dir, short_way);
                EXPECT(r.way == EspeakWay::ShortName, "(reach_espeak_data takes the short name)");
                // A link reaches the library folder itself; a twin is a folder of its own, which holds the same files.
                const fs::path reached = alias.linked ? d : alias.folder / "espeak-ng-data";
                EXPECT(alias.linked || same_tree(d, reached), "the twin standing for the short name holds the library's eSpeak data");
                expect_option_reaches(r, sopt(s, row.key), reached, "the short name is the folder reach_espeak_data chose");
                EXPECT(s.note == espeak_note(row.name, r) && s.note.rfind(std::string(row.name) + " reads its eSpeak-ng data as " + r.folder.u8string(), 0) == 0 &&
                           s.note.find(describe(EspeakWay::ShortName)) != std::string::npos,
                       "the short-name way is noted, naming the family, the folder and the way");
            }

            const size_t held_before = trust->held.size();
            s = plan_espeak(row, dir, &copy_way);
            EXPECT(s.error.empty() && s.options.size() == 1 && sopt(s, row.key) == copy.u8string(),
                   "the private copy, %ProgramData%/Sokuji-<SID>/espeak-<stamp>/espeak-ng-data, reaches the family's option");
            EXPECT(trust->held.size() > held_before && trust->held.back() == top(root, kUser),
                   "the user's folder is held for the family's load, as for Kokoro's");
            r = reach_espeak_data(row.name, dir, copy_way);
            EXPECT(r.way == EspeakWay::Copy, "(reach_espeak_data takes the copy)");
            expect_option_reaches(r, sopt(s, row.key), d, "the copy is the folder reach_espeak_data chose");
            EXPECT(s.note == espeak_note(row.name, r) && s.note.find(describe(EspeakWay::Copy)) != std::string::npos,
                   "the copy way is noted, naming the way");

            s = plan_espeak(row, dir, &no_way);
            EXPECT(s.options.empty() && s.note.empty() && s.error == reach_espeak_data(row.name, dir, no_way).error &&
                       s.error.find(row.name) != std::string::npos && s.error.find(dir.u8string()) != std::string::npos &&
                       s.error.find("code page") != std::string::npos,
                   "no spelling eSpeak-ng opens and nowhere to copy to: the load is refused, naming the family and the folder");

            s = plan_espeak(row, dir, &unsafe_way);
            EXPECT(s.options.empty() && s.note.empty() && s.error.find(dir.u8string()) != std::string::npos &&
                       s.error.find("this user's alone") != std::string::npos && entries(top(taken, kUser)) == 0,
                   "a copy the trust rules refuse refuses the family's load, and nothing is written in another account's folder");
        }
        EXPECT(same_tree(d, copy) && entries(root) == 1 && entries(top(root, kUser)) == 1 &&
                   trust->made == std::vector<fs::path>{top(root, kUser)},
               "every eSpeak family shares the one whole copy, made once");
        EXPECT(trust->was_asked(top(root, kUser)) && trust->was_asked(copy.parent_path()) && trust->was_asked(copy),
               "the user's folder and every folder below it that is used are checked");
        // Kokoro's own line, which ci/build.ps1 looks for, names the way the same way.
        EXPECT(espeak_note("kokoro_tts", reach_espeak_data("kokoro_tts", dir, copy_way)) ==
                   "kokoro_tts reads its eSpeak-ng data as " + copy.u8string() +
                       " (a copy, as the library folder has no spelling eSpeak-ng opens): eSpeak-ng opens folders in this system's code page",
               "Kokoro's note names its copy and the way");
        EXPECT(espeak_note("kokoro_tts", reach_espeak_data("kokoro_tts", lib, machine)).empty(), "the data as it is is not noted");
        // The private copy, in a copy root this test owns: a folder of its own, and still not the user's setting.
        keeps_own_data(dir, d, copy_way);
    }

    // This machine: whichever way it takes to the library's data (on Windows, a %TEMP% with no spelling eSpeak-ng opens
    // gets a private copy).
    leave_nothing(keeps_own_data(lib, data, machine));

    // Review Focus 4: a sanoTTS voice speaks the language it was loaded as, so the load needs it.
    for (const char *name : {"sanotts_nano", "sanotts_piperlite"}) {
        for (const char *bad : {"", "xx"}) {
            const SessionPlan s = plan_session(fam(name), session(model, lib, bad), &machine);
            EXPECT(s.error == std::string(name) + " needs its voice's language in sk_tts_options.language" && s.options.empty(),
                   "sanotts without a voice language is refused (Review Focus 4)");
        }
        for (const char *good : {"de", "DE"})
            EXPECT(plan_session(fam(name), session(model, lib, good), &machine).error.empty(), "sanotts de / DE plans");
    }
    for (const char *l : {"en", "vi", "id", "cs", "de", "es", "fr", "it", "pt", "ro", "ru", "tr", "ne", "hi"})
        EXPECT(plan_session(fam("sanotts_piperlite"), session(model, lib, l), &machine).error.empty(), "every sanotts voice language plans");
    EXPECT(plan_session(fam("kitten_tts"), session(model, lib, ""), &machine).error.empty(), "only sanotts reads the load language");

    // Batch 4: Breeze runs its bf16 activations on every device, Metal included (B4: the f32 path mispronounces); the
    // other new rows add nothing and look for no eSpeak data.
    {
        const EspeakPlatform no_hooks4{};
        const SessionPlan b = plan_session(fam("breeze_tts"), session(model, none), &no_hooks4);
        EXPECT(b.error.empty() && b.options == (std::map<std::string, std::string>{{"breeze_tts.bf16_activations", "on"}}),
               "breeze_tts loads with bf16_activations on");
        for (const char *name : {"outetts", "voxtral_tts", "fish_audio"}) {
            const SessionPlan s4 = plan_session(fam(name), session(model, none), &no_hooks4);
            EXPECT(s4.error.empty() && s4.options.empty() && s4.note.empty(), "outetts, voxtral_tts and fish_audio have an empty session plan");
        }
    }

    // Sopro encodes a session's clip once instead of on every synth (A§6.7); the other batch-3 rows add nothing. None of them
    // looks for eSpeak-ng data: a platform with no hooks at all would throw std::bad_function_call if one did.
    const EspeakPlatform no_hooks{};
    const auto plan_without_espeak = [&](const char *name) {
        try {
            return plan_session(fam(name), session(model, none), &no_hooks);
        } catch (const std::exception &) {
            SessionPlan s;
            s.error = "it looked for eSpeak-ng data";
            return s;
        }
    };
    const SessionPlan sopro = plan_without_espeak("sopro_tts");
    EXPECT(sopro.error.empty() && sopro.options == (std::map<std::string, std::string>{{"sopro_tts.voice_cache_slots", "1"}}),
           "sopro caches its voice");
    const SessionPlan irodori_v5 = plan_without_espeak("irodori_tts_v5");
    EXPECT(irodori_v5.error.empty() &&
               irodori_v5.options == (std::map<std::string, std::string>{{"irodori_tts_v5.codec_decode_chunk_steps", "250"}}),
           "irodori v5 decodes a long clip in windows");
    for (const char *name : {"soprano_tts", "tiny_voca", "gradium_phonon", "pocket_tts_small", "chatterbox_turbo", "kokoro_tts"}) {
        const SessionPlan s = plan_without_espeak(name);
        EXPECT(s.error.empty() && s.options.empty() && s.note.empty(), "a family without an eSpeak option has an empty session plan");
    }
}

// eSpeak-ng's data path buffer (sk_tts_request.h, espeak_path_fits): eSpeak-ng copies <parent>/espeak-ng-data into
// char path_home[N_PATH_HOME] and cuts a longer path short, then looks elsewhere. `lib`'s, as eSpeak-ng gets it:
static size_t espeak_bytes(const fs::path &lib) {
    return fs::absolute(lib).lexically_normal().u8string().size() + std::strlen("/espeak-ng-data");
}
// A library folder under `base` whose <folder>/espeak-ng-data is `bytes` long as eSpeak-ng gets it, made of pieces no
// longer than a file name may be.
static fs::path folder_of_length(const fs::path &base, size_t bytes) {
    fs::path lib = base;
    for (size_t have = espeak_bytes(lib); have + 2 <= bytes; have = espeak_bytes(lib)) {
        size_t take = std::min<size_t>(bytes - have, 201);   // a separator and up to 200 letters
        if (bytes - have - take == 1) --take;                // never leave one byte: a piece takes two at least
        lib /= std::string(take - 1, 'a');
    }
    return lib;
}

// The buffer's size, and this machine (POSIX: the folder as it is, or a refusal, as there is no other spelling or copy).
static void espeak_path_buffer() {
    EXPECT(kEspeakPathHome > 230, "the static eSpeak-ng's path buffer is larger than its own 160 (POSIX) and 230 (Windows) bytes");
    EXPECT(espeak_path_home(4096) == kEspeakPathHome, "where paths may be 4096 bytes long (Linux), a folder may take the whole buffer");
    for (size_t path_max : {size_t(260), size_t(1024)})
        EXPECT(espeak_path_home(path_max) > 160 && espeak_path_home(path_max) + 32 <= path_max,
               "under Windows' MAX_PATH or macOS's PATH_MAX, the folder leaves room for eSpeak-ng's files below it");
    const EspeakPlatform machine = this_platform();
#if defined(_WIN32)
    EXPECT(machine.path_home == espeak_path_home(MAX_PATH), "this machine's eSpeak-ng buffer is the one MAX_PATH leaves");
#elif defined(PATH_MAX)
    EXPECT(machine.path_home == espeak_path_home(PATH_MAX), "this machine's eSpeak-ng buffer is the one PATH_MAX leaves");
#endif
    // The edge, without making a folder: one byte under the size fits (the NUL takes the last), the size itself does not.
    const fs::path edge = fs::temp_directory_path() / "sk_tts_request_espeak_edge";
    EXPECT(espeak_bytes(folder_of_length(edge, 299)) == 299 && espeak_bytes(folder_of_length(edge, 300)) == 300, "(the folders are as long as meant)");
    EXPECT(espeak_path_fits(folder_of_length(edge, 299) / "espeak-ng-data", 300), "<parent>/espeak-ng-data one byte shorter than the buffer fits");
    EXPECT(!espeak_path_fits(folder_of_length(edge, 300) / "espeak-ng-data", 300), "<parent>/espeak-ng-data as long as the buffer does not fit");
    EXPECT(espeak_path_fits(folder_of_length(edge, 300) / "espeak-ng-data", 0), "a platform without a size takes any length");

#if !defined(_WIN32)
    // This machine: a library folder that just fits eSpeak-ng's buffer is used as it is; one byte more and every eSpeak
    // family's load is refused, naming the folder as too long for eSpeak-ng, never handed to eSpeak-ng to cut short.
    if (machine.path_home <= 160 || machine.path_home > kEspeakPathHome) {
        std::printf("FAIL %s:%d this machine's eSpeak-ng buffer is %zu bytes: no folder made for it\n", __FILE__, __LINE__, machine.path_home);
        ++failures;
        return;
    }
    set_env(kEspeakVar, nullptr);
    const fs::path fits = folder_of_length(scratch("espeak_long_fits"), machine.path_home - 1);
    const fs::path fits_data = make_espeak_data(fits);
    const fs::path over = folder_of_length(scratch("espeak_long_over"), machine.path_home);
    make_espeak_data(over);
    EXPECT(espeak_bytes(fits) == machine.path_home - 1 && espeak_bytes(over) == machine.path_home, "(the library folders are as long as meant)");
    EspeakReach r = ensure_espeak_data(fits, machine);
    EXPECT(r.error.empty() && r.way == EspeakWay::BesideLibrary && espeak_var() == fits_data.u8string(),
           "Kokoro: a library folder that just fits eSpeak-ng's buffer is used as it is");
    set_env(kEspeakVar, nullptr);
    r = ensure_espeak_data(over, machine);
    EXPECT(r.folder.empty() && r.error.find("kokoro_tts") != std::string::npos && r.error.find(over.u8string()) != std::string::npos &&
               r.error.find("too long for eSpeak-ng") != std::string::npos && espeak_var().empty(),
           "Kokoro: a library folder one byte too long for eSpeak-ng's buffer is refused, named, and nothing is set");
    for (const EspeakRow &row : kEspeakRows) {
        EXPECT(sopt(plan_espeak(row, fits, &machine), row.key) == fits_data.u8string(), "an eSpeak family loads from a library folder that just fits");
        const SessionPlan s = plan_espeak(row, over, &machine);
        EXPECT(s.options.empty() && s.note.empty() && s.error.find(row.name) != std::string::npos &&
                   s.error.find(over.u8string()) != std::string::npos && s.error.find("too long for eSpeak-ng") != std::string::npos,
               "an eSpeak family's load from a library folder too long for eSpeak-ng is refused, naming the family and the folder");
    }
    set_env(kEspeakVar, nullptr);
#endif
}

// Windows, modelled on every platform: eSpeak-ng's buffer as MAX_PATH leaves it, and eSpeak-ng opening only an ASCII
// parent. An ASCII library folder too long for that buffer is not used as it is: its 8.3 short name is, or else the private
// copy. A short name or a %ProgramData% as long is passed over in turn, and with no way left the load is refused, naming the
// folder as too long for eSpeak-ng.
static void espeak_path_too_long_windows() {
    if (!ascii_scratch("a library folder too long for eSpeak-ng on Windows")) return;
    const size_t limit = espeak_path_home(260);
    const fs::path base = scratch("espeak_wlong");
    const fs::path fits = folder_of_length(base / "fits", limit - 1);
    const fs::path fits_data = make_espeak_data(fits);
    const fs::path dir = folder_of_length(base / "lib", limit);
    const fs::path data = make_espeak_data(dir);
    // Its 8.3 short name: a directory symlink standing for it, or a twin where links are not allowed. And one as long.
    const fs::path alias = scratch("espeak_wlong_alias") / "LIB~1";
    std::error_code ec;
    fs::create_directory_symlink(dir, alias, ec);
    if (ec) make_espeak_data(alias);
    const fs::path long_alias = folder_of_length(base / "alias", limit);
    make_espeak_data(long_alias);
    EXPECT(espeak_bytes(fits) == limit - 1 && espeak_bytes(dir) == limit && espeak_bytes(long_alias) == limit, "(the library folders are as long as meant)");
    const auto shortens_to = [&dir](const fs::path &to) {
        return [&dir, to](const fs::path &x) { return x == dir ? to : x; };
    };
    const auto windows = [&](std::function<fs::path(const fs::path &)> short_name, fs::path root,
                             std::shared_ptr<Trust> trust = std::make_shared<Trust>()) {
        EspeakPlatform p = modelled(std::move(short_name), std::move(root), std::move(trust));
        p.path_home = limit;
        return p;
    };

    EspeakReach r = reach_espeak_data("kokoro_tts", fits, windows(unchanged, {}));
    EXPECT(r.error.empty() && r.way == EspeakWay::BesideLibrary && r.folder == fits_data, "an ASCII library folder that just fits is used as it is");

    const EspeakPlatform short_way = windows(shortens_to(alias), {});
    r = reach_espeak_data("kokoro_tts", dir, short_way);
    EXPECT(r.error.empty() && r.way == EspeakWay::ShortName && r.folder == alias / "espeak-ng-data",
           "an ASCII library folder one byte too long is reached by its 8.3 short name");
    for (const EspeakRow &row : kEspeakRows)
        EXPECT(sopt(plan_espeak(row, dir, &short_way), row.key) == (alias / "espeak-ng-data").u8string(),
               "every eSpeak family takes the short name of a library folder too long for eSpeak-ng");

    const fs::path root = scratch("espeak_wlong_root");   // stands for %ProgramData%
    const EspeakPlatform copy_way = windows(shortens_to(long_alias), root);
    const fs::path copy = top(root, kUser) / ("espeak-" + espeak_data_stamp(data)) / "espeak-ng-data";
    r = reach_espeak_data("kokoro_tts", dir, copy_way);
    EXPECT(r.error.empty() && r.way == EspeakWay::Copy && r.folder == copy && same_tree(data, copy),
           "a short name as long is passed over, and the private copy is used");
    for (const EspeakRow &row : kEspeakRows)
        EXPECT(sopt(plan_espeak(row, dir, &copy_way), row.key) == copy.u8string(), "every eSpeak family takes that copy");

    const EspeakPlatform no_way = windows(shortens_to(long_alias), {});
    r = reach_espeak_data("kokoro_tts", dir, no_way);
    EXPECT(r.folder.empty() && r.error.find(dir.u8string()) != std::string::npos && r.error.find("too long for eSpeak-ng") != std::string::npos,
           "no short name that fits and no copy: refused, naming the folder as too long for eSpeak-ng");
    for (const EspeakRow &row : kEspeakRows) {
        const SessionPlan s = plan_espeak(row, dir, &no_way);
        EXPECT(s.options.empty() && s.error == reach_espeak_data(row.name, dir, no_way).error && s.error.find(row.name) != std::string::npos,
               "an eSpeak family's load is refused with that error, naming the family");
    }

    // A %ProgramData% so long that the copy would not fit either: refused before anything is made in it.
    const fs::path deep = folder_of_length(base / "programdata", limit - 40);
    fs::create_directories(deep);
    r = reach_espeak_data("kokoro_tts", dir, windows(unchanged, deep));
    EXPECT(r.folder.empty() && r.error.find(dir.u8string()) != std::string::npos && r.error.find("too long for eSpeak-ng") != std::string::npos &&
               r.error.find("a copy under " + deep.u8string() + " would be too long for eSpeak-ng") != std::string::npos && entries(deep) == 0,
           "a %ProgramData% too long for the copy is refused, naming it, and nothing is made in it");
}

// The eSpeak-ng data folder is found once per process for every family (EspeakPlatform::memo; sk_tts_load uses
// this_process()). How often a platform's hooks are asked:
struct Asked {
    std::atomic<int> opens{0}, short_name{0}, distrust{0}, make_private{0}, pin{0};
    int total() const { return opens + short_name + distrust + make_private + pin; }
    // Every hook but distrust, which a load that reuses a remembered copy still asks: it checks the copy again, as the copy
    // path checks one it finds in place (espeak_memo_copy_checked).
    int lookup() const { return opens + short_name + make_private + pin; }
};
static EspeakPlatform counting(EspeakPlatform p, const std::shared_ptr<Asked> &n) {
    p.opens = [n, f = p.opens](const fs::path &d) { ++n->opens; return f(d); };
    p.short_name = [n, f = p.short_name](const fs::path &d) { ++n->short_name; return f(d); };
    p.distrust = [n, f = p.distrust](const fs::path &d, const std::string &u, bool own) { ++n->distrust; return f(d, u, own); };
    p.make_private = [n, f = p.make_private](const fs::path &d, const std::string &u, std::error_code &ec) {
        ++n->make_private;
        return f(d, u, ec);
    };
    p.pin = [n, f = p.pin](const fs::path &d, const std::string &u) { ++n->pin; return f(d, u); };
    return p;
}
// Windows' Copy way, modelled (no 8.3 name), as it asks every hook, with a memo of its own: the platform, and the copy
// <root>/Sokuji-<SID>/espeak-<stamp>/espeak-ng-data it makes of `data`.
struct MemoWay {
    EspeakPlatform platform;
    fs::path       copy;
};
static MemoWay memo_copy_way(const char *root_name, const fs::path &data, const std::shared_ptr<Asked> &n) {
    const fs::path root = scratch(root_name);   // stands for %ProgramData%
    EspeakPlatform p = counting(modelled(unchanged, root), n);
    p.memo = std::make_shared<EspeakMemo>();
    return {p, top(root, kUser) / ("espeak-" + espeak_data_stamp(data)) / "espeak-ng-data"};
}

static void espeak_memo() {
    if (!ascii_scratch("the eSpeak-ng data found once per process")) return;
    set_env(kEspeakVar, nullptr);
    const fs::path dir = scratch_u8("espeak_memo_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);

    // An option family first: it finds the copy, asking the hooks, and notes the way. Every later load, of any eSpeak
    // family, gets that folder without looking it up again (only the copy's own check: distrust), and notes nothing.
    const auto n = std::make_shared<Asked>();
    const MemoWay first = memo_copy_way("espeak_memo_root", data, n);
    SessionPlan s = plan_espeak(kEspeakRows[0], dir, &first.platform);
    EXPECT(s.error.empty() && sopt(s, kEspeakRows[0].key) == first.copy.u8string() && !s.note.empty() && n->pin == 1,
           "the first load finds the private copy, holding the user's folder, and notes the way");
    const int asked = n->lookup(), distrusted = n->distrust;
    for (const EspeakRow &row : kEspeakRows) {
        s = plan_espeak(row, dir, &first.platform);
        EXPECT(s.error.empty() && sopt(s, row.key) == first.copy.u8string() && s.note.empty(), "every later load gets that folder and notes nothing");
    }
    EXPECT(n->lookup() == asked && n->distrust == distrusted + 2 * std::size(kEspeakRows),
           "a later load for the same library folder looks nothing up: it only checks the copy's two folders again");
    // Kokoro after them: the same folder, through AUDIOCPP_ESPEAK_DATA, remembered, so its warning is not logged again.
    EspeakReach k = ensure_espeak_data(dir, first.platform);
    EXPECT(k.error.empty() && k.remembered && k.folder == first.copy && espeak_var() == first.copy.u8string() &&
               espeak_note("kokoro_tts", k).empty() && n->lookup() == asked,
           "Kokoro after them gets the same folder, looks nothing up and notes nothing");
    set_env(kEspeakVar, nullptr);

    // Kokoro first: it finds the copy and notes the way; the option families then get its folder, asking and noting nothing.
    const auto m = std::make_shared<Asked>();
    const MemoWay kokoro_first = memo_copy_way("espeak_memo_root2", data, m);
    k = ensure_espeak_data(dir, kokoro_first.platform);
    EXPECT(k.error.empty() && !k.remembered && k.folder == kokoro_first.copy && espeak_var() == kokoro_first.copy.u8string() &&
               !espeak_note("kokoro_tts", k).empty(),
           "Kokoro first finds the copy and notes the way");
    const int kokoro_asked = m->lookup();
    for (const EspeakRow &row : kEspeakRows) {
        s = plan_espeak(row, dir, &kokoro_first.platform);
        EXPECT(s.error.empty() && sopt(s, row.key) == kokoro_first.copy.u8string() && s.note.empty(), "an option family after Kokoro gets its folder");
    }
    EXPECT(m->lookup() == kokoro_asked, "and looks nothing up");
    set_env(kEspeakVar, nullptr);
    // Another library folder is a lookup of its own.
    const fs::path other = scratch("espeak_memo_other");
    const fs::path other_data = make_espeak_data(other);
    s = plan_espeak(kEspeakRows[0], other, &kokoro_first.platform);
    EXPECT(s.error.empty() && sopt(s, kEspeakRows[0].key) == other_data.u8string() && m->lookup() > kokoro_asked,
           "another library folder is looked up on its own");

    // A refusal is not remembered: the next load asks again, and once eSpeak-ng can open the folder it loads, and that
    // folder is remembered. An ASCII library folder of its own, with eSpeak-ng's reader modelled by a switch alone: the
    // four families read their option back narrowly (reads_back_as, not modelled), so on Windows a non-ASCII folder that
    // the model let through would still be refused there.
    const fs::path retry = scratch("espeak_memo_retry");
    const fs::path retry_data = make_espeak_data(retry);
    const auto r = std::make_shared<Asked>();
    const auto spelled = std::make_shared<std::atomic<bool>>(false);
    EspeakPlatform no_way = modelled(unchanged, {});
    no_way.opens = [spelled](const fs::path &) { return spelled->load(); };
    no_way = counting(no_way, r);
    no_way.memo = std::make_shared<EspeakMemo>();
    s = plan_espeak(kEspeakRows[0], retry, &no_way);
    EXPECT(!s.error.empty() && s.options.empty() && r->opens == 1, "(no spelling and no copy: refused)");
    s = plan_espeak(kEspeakRows[0], retry, &no_way);
    EXPECT(!s.error.empty() && r->opens == 2, "a refusal is not remembered: the next load asks the platform again");
    spelled->store(true);
    s = plan_espeak(kEspeakRows[0], retry, &no_way);
    EXPECT(s.error.empty() && sopt(s, kEspeakRows[0].key) == retry_data.u8string() && r->opens == 3, "once the folder can be opened, the load goes ahead");
    s = plan_espeak(kEspeakRows[1], retry, &no_way);
    EXPECT(s.error.empty() && sopt(s, kEspeakRows[1].key) == retry_data.u8string() && r->opens == 3, "and that folder is remembered");
    // The same for data that was missing and is put back.
    const fs::path later = scratch("espeak_memo_later");
    EspeakPlatform plain = modelled(unchanged, {});
    plain.memo = std::make_shared<EspeakMemo>();
    s = plan_espeak(kEspeakRows[0], later, &plain);
    EXPECT(s.error.find("is missing") != std::string::npos, "(no data: refused)");
    const fs::path later_data = make_espeak_data(later);
    s = plan_espeak(kEspeakRows[0], later, &plain);
    EXPECT(s.error.empty() && sopt(s, kEspeakRows[0].key) == later_data.u8string(), "data put back after a refusal is found by the next load");

    // Loads racing each other on a fresh memo look the folder up once: one hold, one note, one folder.
    const auto race = std::make_shared<Asked>();
    const MemoWay racing = memo_copy_way("espeak_memo_race", data, race);
    std::vector<SessionPlan> plans(8);
    std::vector<std::thread> threads;
    for (size_t i = 0; i < plans.size(); ++i)
        threads.emplace_back([&, i] { plans[i] = plan_espeak(kEspeakRows[i % 5], dir, &racing.platform); });
    for (std::thread &t : threads) t.join();
    size_t reached = 0, noted = 0;
    for (size_t i = 0; i < plans.size(); ++i) {
        reached += plans[i].error.empty() && sopt(plans[i], kEspeakRows[i % 5].key) == racing.copy.u8string();
        noted += !plans[i].note.empty();
    }
    EXPECT(reached == plans.size() && noted == 1 && race->make_private == 1 && race->pin == 1,
           "8 loads at once look the folder up once: all get it, one holds the user's folder, one notes the way");

    // sk_tts_load's own platform: one memo for the process, which a load with no platform given fills.
    EXPECT(this_process().memo && this_process().memo == this_process().memo && !this_platform().memo,
           "this_process() has the process's one memo; this_platform() has none");
    const fs::path lib = scratch("espeak_memo_process");
    const fs::path lib_data = make_espeak_data(lib);
    s = plan_espeak(kEspeakRows[0], lib);
    bool kept = false;
    EspeakReach entry;
    {
        const std::shared_ptr<EspeakMemo> memo = this_process().memo;
        std::lock_guard<std::mutex> lock(memo->mutex);
        kept = memo->found.count(lib) == 1;
        if (kept) entry = memo->found.at(lib);
    }
    // The folder the load chose, however it is spelled (on Windows a long %TEMP% may need its 8.3 name), is the one kept,
    // and it reaches the library's data.
    EXPECT(s.error.empty() && kept && entry.folder.u8string() == sopt(s, kEspeakRows[0].key),
           "a load with no platform given keeps its folder in the process's memo");
    expect_option_reaches(entry, sopt(s, kEspeakRows[0].key), lib_data, "the kept folder reaches the library's eSpeak data");
}


// A remembered private copy (native 1.5.1) is checked again by every load that would reuse it, as the copy path checks one
// it finds in place (there, this user's, the library's bytes): another of the user's processes, a cleaner or a failing
// disk can change it while this process runs. One that is not whole takes the copy path again, which repairs it.
static void espeak_memo_copy_checked() {
    if (!ascii_scratch("a remembered copy checked again")) return;
    set_env(kEspeakVar, nullptr);
    const fs::path dir = scratch_u8("espeak_memo_check_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);
    const auto n = std::make_shared<Asked>();
    const MemoWay way = memo_copy_way("espeak_memo_check_root", data, n);
    const auto reaches_whole_copy = [&](const SessionPlan &plan, const EspeakRow &row) {
        return plan.error.empty() && sopt(plan, row.key) == way.copy.u8string() && same_tree(data, way.copy);
    };
    SessionPlan s = plan_espeak(kEspeakRows[0], dir, &way.platform);
    EXPECT(reaches_whole_copy(s, kEspeakRows[0]) && n->pin == 1 && n->make_private == 1, "(the first load makes the copy)");
    const int opens = n->opens, made = n->make_private, held = n->pin;

    // Whole: reused as it is; nothing is copied, made or held again.
    s = plan_espeak(kEspeakRows[1], dir, &way.platform);
    EXPECT(reaches_whole_copy(s, kEspeakRows[1]) && n->opens == opens && n->make_private == made && n->pin == held,
           "a whole copy is reused as it is");

    // A file's bytes changed: the load repairs the copy before it hands it on.
    write(way.copy / "phontab", "phontab, changed");
    s = plan_espeak(kEspeakRows[2], dir, &way.platform);
    EXPECT(reaches_whole_copy(s, kEspeakRows[2]) && slurp(way.copy / "phontab") == "phontab v1",
           "a remembered copy whose bytes changed is repaired before it is used again");
    // A file gone.
    std::error_code ec;
    fs::remove(way.copy / "lang" / "gmw" / "en-US", ec);
    s = plan_espeak(kEspeakRows[3], dir, &way.platform);
    EXPECT(reaches_whole_copy(s, kEspeakRows[3]), "a remembered copy missing a file is repaired");
    // A file added (eSpeak-ng reads every voice and language file it finds).
    write(way.copy / "voices" / "!v" / "planted", "voice");
    s = plan_espeak(kEspeakRows[4], dir, &way.platform);
    EXPECT(reaches_whole_copy(s, kEspeakRows[4]) && !fs::exists(way.copy / "voices" / "!v" / "planted"),
           "a remembered copy with a file added is repaired");
    // The whole copy gone: Kokoro's load makes it again and hands audio.cpp that folder.
    fs::remove_all(way.copy.parent_path(), ec);
    const EspeakReach k = ensure_espeak_data(dir, way.platform);
    EXPECT(k.error.empty() && k.folder == way.copy && espeak_var() == way.copy.u8string() && same_tree(data, way.copy),
           "a remembered copy that was removed is made again");
    set_env(kEspeakVar, nullptr);
    EXPECT(n->pin >= held && n->make_private == made, "the user's folder was never made again: only what is below it");
}

// AUDIOCPP_ESPEAK_DATA as Kokoro's first load left it. In the app the variable stays set for the rest of the process, so
// every later Kokoro load finds it set: one this process set itself is not the user's setting. That load gets the folder
// as any later load does (remembered, a copy checked again and repaired); only a value the user set is left alone,
// unchecked. The variable is written only when its value changes: audio.cpp reads it on every Kokoro synthesis
// (g2p_multilingual.cpp:90-94), and Windows' _putenv_s frees the string an earlier getenv returned, so rewriting it while
// another Kokoro handle speaks could hand that reader freed memory.
static void espeak_memo_variable_ours() {
    if (!ascii_scratch("the variable this process set")) return;
    set_env(kEspeakVar, nullptr);
    const fs::path dir = scratch_u8("espeak_memo_ours_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);
    const auto n = std::make_shared<Asked>();
    MemoWay way = memo_copy_way("espeak_memo_ours_root", data, n);
    const auto writes = std::make_shared<int>(0);
    way.platform.set_variable = [writes, set = way.platform.set_variable](const std::string &v) { return ++*writes, set(v); };
    EspeakReach k = ensure_espeak_data(dir, way.platform);
    EXPECT(k.error.empty() && k.way == EspeakWay::Copy && espeak_var() == way.copy.u8string() && !espeak_note("kokoro_tts", k).empty() &&
               *writes == 1,
           "(the first Kokoro load makes the copy, sets the variable and gives the warning)");

    // The variable is still set, as the first load left it.
    k = ensure_espeak_data(dir, way.platform);
    EXPECT(k.error.empty() && k.way == EspeakWay::Copy && k.remembered && k.folder == way.copy &&
               espeak_var() == way.copy.u8string() && espeak_note("kokoro_tts", k).empty(),
           "a later Kokoro load takes the variable it set as its own: the folder remembered, no warning again");
    EXPECT(*writes == 1, "a later Kokoro load that reaches the same folder leaves the variable unwritten");
    std::error_code ec;
    fs::remove_all(way.copy.parent_path(), ec);
    k = ensure_espeak_data(dir, way.platform);
    EXPECT(k.error.empty() && k.way == EspeakWay::Copy && k.folder == way.copy && espeak_var() == way.copy.u8string() &&
               same_tree(data, way.copy) && *writes == 1,
           "a copy removed while the variable is still set is made again by the next Kokoro load, in the same place");

    // A value the user set (here after the first load; in life, before the process starts) is still theirs.
    set_env(kEspeakVar, "/elsewhere/espeak-ng-data");
    k = ensure_espeak_data(dir, way.platform);
    EXPECT(k.error.empty() && k.way == EspeakWay::UserSetting && k.folder.empty() && espeak_var() == "/elsewhere/espeak-ng-data",
           "a value the user set is left alone");
    set_env(kEspeakVar, nullptr);
}

// The one-time warning (espeak_note) is tracked apart from the lookup (native 1.5.1). A Kokoro load that found the folder
// but was refused after (setting AUDIOCPP_ESPEAK_DATA failed) gave no warning; the folder stays found, and the next load
// that uses it gives the warning, once.
static void espeak_memo_warning() {
    if (!ascii_scratch("the eSpeak-ng warning once per process")) return;
    set_env(kEspeakVar, nullptr);
    const fs::path dir = scratch_u8("espeak_memo_warn_J\xC3\xBCrgen");
    const fs::path data = make_espeak_data(dir);
    const auto n = std::make_shared<Asked>();
    MemoWay way = memo_copy_way("espeak_memo_warn_root", data, n);
    const auto refuse_first = std::make_shared<std::atomic<int>>(0);
    way.platform.set_variable = [refuse_first, set = way.platform.set_variable](const std::string &v) {
        return refuse_first->fetch_add(1) > 0 && set(v);
    };
    EspeakReach k = ensure_espeak_data(dir, way.platform);
    EXPECT(k.error.find("setting AUDIOCPP_ESPEAK_DATA failed") != std::string::npos && espeak_note("kokoro_tts", k).empty(),
           "(the variable cannot be set: the load is refused, with no warning)");
    k = ensure_espeak_data(dir, way.platform);
    EXPECT(k.error.empty() && k.remembered && k.folder == way.copy && !espeak_note("kokoro_tts", k).empty(),
           "the next load reuses the folder found before and gives the warning the refused load never gave");
    set_env(kEspeakVar, nullptr);
    k = ensure_espeak_data(dir, way.platform);
    EXPECT(k.error.empty() && espeak_note("kokoro_tts", k).empty(), "a later Kokoro load gives it no more");
    set_env(kEspeakVar, nullptr);
    for (const EspeakRow &row : kEspeakRows) {
        const SessionPlan s = plan_espeak(row, dir, &way.platform);
        EXPECT(s.error.empty() && sopt(s, row.key) == way.copy.u8string() && s.note.empty(), "nor does an option family after it");
    }

    // The same for an option family first: one refused after the lookup (its folder's spelling does not read back) notes
    // nothing, and the warning comes with the first load that uses the folder. Modelled by a reader that refuses once.
    const fs::path dir2 = scratch_u8("espeak_memo_warn2_J\xC3\xBCrgen");
    const fs::path data2 = make_espeak_data(dir2);
    const auto m = std::make_shared<Asked>();
    MemoWay way2 = memo_copy_way("espeak_memo_warn2_root", data2, m);
    const auto refuse = std::make_shared<std::atomic<bool>>(true);
    way2.platform.set_variable = [refuse, set = way2.platform.set_variable](const std::string &v) { return !refuse->exchange(false) && set(v); };
    k = ensure_espeak_data(dir2, way2.platform);
    EXPECT(!k.error.empty(), "(Kokoro first, refused after its lookup)");
    const SessionPlan first = plan_espeak(kEspeakRows[0], dir2, &way2.platform);
    EXPECT(first.error.empty() && !first.note.empty(), "an option family after a refused Kokoro load gives the warning");
    const SessionPlan second = plan_espeak(kEspeakRows[1], dir2, &way2.platform);
    EXPECT(second.error.empty() && second.note.empty(), "once");
    set_env(kEspeakVar, nullptr);
}

// ---- batch 3 (work/native-ggml1/batch3-facts-a.md, batch3-facts-b.md) ----
static RequestInputs sano(const char *language, const char *load) {
    RequestInputs r = in(language);
    r.load_language = load;
    return r;
}
static RequestInputs sped(const char *language, float speed) {
    RequestInputs r = in(language);
    r.speed = speed;
    return r;
}
static bool is_sano(const char *name) { return std::string(name).rfind("sanotts_", 0) == 0; }
static const char *const kBatch3[] = {"kitten_tts", "inflect_v2", "piper_tts", "sanotts_nano", "sanotts_piperlite", "soprano_tts",
                                      "sopro_tts", "tiny_voca", "gradium_phonon", "pocket_tts_small", "chatterbox_turbo"};

static void batch3_rows() {
    // streams: the four whose spec lists streaming (pull events, read by sk_tts's loop) and whose streaming path applies
    // what their offline path does (streaming Task 17); the other six are offline-only in audio.cpp.
    struct Row { const char *name; const char *engine; bool clones; int rate; bool voice_required; bool streams; };
    const Row rows[] = {
        {"kitten_tts", "kitten_tts", false, 24000, false, false},     {"inflect_v2", "inflect_v2", false, 24000, false, false},
        {"piper_tts", "piper_tts", false, 22050, false, false},       {"sanotts_nano", "sanotts", false, 24000, false, false},
        {"sanotts_piperlite", "sanotts", false, 22050, false, false}, {"soprano_tts", "soprano_tts", false, 32000, false, true},
        {"sopro_tts", "sopro_tts", true, 24000, true, true},          {"tiny_voca", "tiny_voca", false, 24000, false, false},
        {"gradium_phonon", "gradium_phonon", false, 24000, false, true},
        {"pocket_tts_small", "pocket_tts_small", true, 24000, false, true},
        {"chatterbox_turbo", "chatterbox_turbo", false, 24000, false, false},
    };
    for (const Row &r : rows) {
        const FamilyInfo &f = fam(r.name);
        EXPECT(std::string(f.engine_family) == r.engine, "batch3 engine family");
        if (f.streaming != r.streams) { std::printf("FAIL batch3_rows: %s streaming=%d, want %d\n", r.name, f.streaming, r.streams); ++failures; }
        EXPECT(f.task == Task::Tts && !f.transcript_required && !f.sample_decode && !f.accepts_do_sample &&
                   !f.accepts_reference_text, "batch3 row flags");
        EXPECT(f.clones == r.clones && f.default_rate == r.rate && f.voice_required == r.voice_required, "batch3 row clones, rate, voice_required");
    }
}

static void batch3_english_only() {
    for (const char *name : {"kitten_tts", "inflect_v2", "piper_tts", "soprano_tts", "tiny_voca", "gradium_phonon", "pocket_tts_small", "chatterbox_turbo"}) {
        for (const char *l : {"en", "en-GB", "en-US"}) {
            const RequestPlan p = plan_request(fam(name), in(l));
            EXPECT(p.error.empty() && p.text_language == "en", "english-only family sends en");
        }
        const RequestPlan de = plan_request(fam(name), in("de"));
        EXPECT(de.error.find("en") != std::string::npos, "english-only family refuses de, naming en");
        EXPECT(!plan_request(fam(name), in("")).error.empty(), "english-only family refuses an empty language");
    }
}

static void batch3_kitten_tiny_voca() {
    RequestPlan p = plan_request(fam("kitten_tts"), in("en"));
    EXPECT(p.options.empty(), "kitten_tts speed 1: no options");
    p = plan_request(fam("kitten_tts"), sped("en", 1.2f));
    EXPECT(p.options.size() == 1 && opt(p, "speed") == "1.200000", "kitten_tts speed 1.2");
    EXPECT(opt(plan_request(fam("kitten_tts"), sped("en", 9.0f)), "speed") == "9.000000", "kitten_tts speed is not clamped");
    p = plan_request(fam("kitten_tts"), with_preset("en", "Bella"));
    EXPECT(p.error.empty() && p.cached_voice_id == "Bella", "kitten_tts preset");
    EXPECT(static_presets(fam("kitten_tts")) ==
               std::vector<std::string>({"Leo", "Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki"}), "kitten_tts presets, Leo first");

    p = plan_request(fam("tiny_voca"), with_preset("en", "F2"));
    EXPECT(p.error.empty() && p.cached_voice_id == "F2", "tiny_voca preset");
    EXPECT(static_presets(fam("tiny_voca")) == std::vector<std::string>({"M2", "F2"}), "tiny_voca presets");
}

static void batch3_speed() {
    EXPECT(opt(plan_request(fam("inflect_v2"), sped("en", 3.0f)), "speed") == "2.000000", "inflect clamps to 2.0");
    EXPECT(opt(plan_request(fam("piper_tts"), sped("en", 0.3f)), "speed") == "0.500000", "piper clamps to 0.5");
    EXPECT(opt(plan_request(fam("sanotts_piperlite"), [] { RequestInputs r = sano("de", "de"); r.speed = 2.5f; return r; }()), "speed") == "2.000000",
           "sanotts clamps to 2.0");
    EXPECT(opt(plan_request(fam("tiny_voca"), sped("en", 5.0f)), "speed") == "4.000000", "tiny_voca clamps to 4.0");
    EXPECT(opt(plan_request(fam("tiny_voca"), sped("en", 0.2f)), "speed") == "0.250000", "tiny_voca clamps to 0.25");
    EXPECT(!has(plan_request(fam("inflect_v2"), in("en")), "speed"), "no speed at 1.0");
    for (const char *name : {"soprano_tts", "gradium_phonon", "chatterbox_turbo"})
        EXPECT(!has(plan_request(fam(name), sped("en", 1.5f)), "speed"), "speed is never sent for the strict families");
    RequestInputs c = with_clip("en", "");
    c.speed = 1.5f;
    for (const char *name : {"sopro_tts", "pocket_tts_small"})
        EXPECT(!has(plan_request(fam(name), c), "speed"), "speed is never sent for the clone-only families");
}

static void batch3_voices() {
    for (const char *name : {"sopro_tts", "pocket_tts_small"}) {
        const RequestPlan p = plan_request(fam(name), with_clip("en", "hello"));
        EXPECT(p.error.empty() && p.send_clip && !has(p, "reference_text"), "clip sent without reference_text");
    }
    for (const char *name : kBatch3) {
        const FamilyInfo &f = fam(name);
        if (f.clones) continue;
        const RequestPlan p = plan_request(f, is_sano(name) ? [&] { RequestInputs r = with_clip("de", "hello"); r.load_language = "de"; return r; }()
                                                            : with_clip("en", "hello"));
        EXPECT(p.error.empty() && !p.send_clip, "a clip is dropped, not refused");
    }
    // sopro: languages and the clip it needs.
    EXPECT(plan_request(fam("sopro_tts"), with_clip("pt-BR", "")).text_language == "pt", "sopro pt-BR -> pt");
    EXPECT(plan_request(fam("sopro_tts"), with_clip("DE", "")).text_language == "de", "sopro DE -> de");
    EXPECT(!plan_request(fam("sopro_tts"), with_clip("es", "")).error.empty(), "sopro refuses es");
    EXPECT(!plan_request(fam("sopro_tts"), in("en")).error.empty(), "sopro without a clip is refused");
    // The nine that drop a preset.
    for (const char *name : {"gradium_phonon", "pocket_tts_small", "inflect_v2", "piper_tts", "sanotts_nano", "sanotts_piperlite", "soprano_tts",
                             "chatterbox_turbo"}) {
        RequestInputs r = with_preset(is_sano(name) ? "de" : "en", "anything");
        r.load_language = "de";
        const RequestPlan p = plan_request(fam(name), r);
        EXPECT(p.error.empty() && p.cached_voice_id.empty(), "preset dropped");
        EXPECT(static_presets(fam(name)).empty(), "no static presets");
    }
    EXPECT(static_presets(fam("sopro_tts")).empty(), "sopro has no static presets");
}

static void batch3_sanotts() {
    EXPECT(plan_request(fam("sanotts_piperlite"), sano("de", "de")).text_language == "de", "sanotts de");
    EXPECT(plan_request(fam("sanotts_piperlite"), sano("pt-BR", "pt")).text_language == "pt", "sanotts pt-BR on a pt voice");
    EXPECT(plan_request(fam("sanotts_nano"), sano("en-US", "en")).text_language == "en", "sanotts en-US on an en voice");
    RequestPlan p = plan_request(fam("sanotts_piperlite"), sano("fr", "de"));
    EXPECT(p.error.find("'de'") != std::string::npos, "sanotts mismatch names the voice language");
    EXPECT(!plan_request(fam("sanotts_piperlite"), sano("de", "")).error.empty(), "sanotts without a load language is refused");
    EXPECT(!plan_request(fam("sanotts_piperlite"), sano("", "de")).error.empty(), "sanotts without a session language is refused");
}

static void batch3_seed_and_leaks() {
    for (const char *name : kBatch3) {
        const bool sano_row = is_sano(name);
        RequestInputs r = fam(name).clones ? with_clip(sano_row ? "de" : "en", "x") : in(sano_row ? "de" : "en");
        r.load_language = "de";
        const RequestPlan p = plan_request(fam(name), r);
        EXPECT(p.error.empty(), "batch3 plan has no error");
        EXPECT(opt(p, "seed") == (draws_own_seed(fam(name)) ? "<unset>" : kDrawText), "batch3 seed");
        EXPECT(!has(p, "do_sample") && !has(p, "reference_text") && !has(p, "language"), "batch3 plans carry no do_sample, reference_text or language");
    }
}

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
    struct Card { const char *family; std::vector<const char *> langs; bool clip; const char *load = ""; };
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
        // batch 3: the languages each card lists (Tasks 5-14); sanoTTS cards pass their voice language as the load language
        {"kitten_tts", {"en"}, false}, {"inflect_v2", {"en"}, false}, {"piper_tts", {"en"}, false}, {"soprano_tts", {"en"}, false},
        {"tiny_voca", {"en"}, false}, {"gradium_phonon", {"en"}, false}, {"pocket_tts_small", {"en"}, true}, {"chatterbox_turbo", {"en"}, false},
        {"sopro_tts", {"en", "pt", "fr", "de"}, true},
        {"sanotts_nano", {"en"}, false, "en"},
        {"sanotts_piperlite", {"en"}, false, "en"}, {"sanotts_piperlite", {"vi"}, false, "vi"}, {"sanotts_piperlite", {"id"}, false, "id"},
        {"sanotts_piperlite", {"cs"}, false, "cs"}, {"sanotts_piperlite", {"de"}, false, "de"}, {"sanotts_piperlite", {"es"}, false, "es"},
        {"sanotts_piperlite", {"fr"}, false, "fr"}, {"sanotts_piperlite", {"it"}, false, "it"}, {"sanotts_piperlite", {"pt"}, false, "pt"},
        {"sanotts_piperlite", {"ro"}, false, "ro"}, {"sanotts_piperlite", {"ru"}, false, "ru"}, {"sanotts_piperlite", {"tr"}, false, "tr"},
        {"sanotts_piperlite", {"ne"}, false, "ne"}, {"sanotts_piperlite", {"hi"}, false, "hi"},
        // batch 4: the languages each card lists (Tasks 8-12); the four clip cards need a clip and its transcript
        {"zipvoice", {"en", "zh"}, true},
        {"outetts", {"ar", "be", "bn", "de", "en", "es", "fa", "fr", "hu", "it", "ja", "ka", "ko", "lt", "lv", "nl", "pl", "pt", "ru", "sw", "ta", "uk", "zh"}, true},
        {"voxtral_tts", {"en", "fr", "es", "de", "it", "pt", "nl", "ar", "hi"}, false},
        {"breeze_tts", {"zh", "en"}, true},
        {"fish_audio", {"zh", "en", "ja", "ko", "es", "pt", "ar", "ru", "fr", "de", "sv", "it", "tr", "no", "nl", "cy", "eu", "ca", "da", "gl", "ta",
                        "hu", "fi", "pl", "et", "hi", "la", "ur", "th", "vi", "jv", "bn", "yo", "sl", "cs", "sw", "nn", "he", "ms", "uk", "id", "kk",
                        "bg", "lv", "my", "fil", "sk", "ne", "fa", "af", "el", "bo", "hr", "ro", "sn", "mi", "yi", "am", "be", "km", "is", "az", "sd",
                        "br", "sq", "ps", "mn", "ht", "ml", "sr", "sa", "te", "ka", "bs", "pa", "lt", "kn", "si", "hy", "mr", "as", "gu", "fo"}, true},
        // batch 5
        {"qwen3_tts_custom", {"zh", "en", "ja", "ko", "de", "fr", "ru", "pt", "es", "it"}, false},
        {"libra_tts", {"en", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "ru", "ar", "hi", "pa", "bn", "ur", "id"}, false},
        {"kitten_tts_mini2", {"en", "de", "es", "it", "pt", "ru", "hi", "fr", "da", "fi", "ko", "nl", "sv", "sw", "tr"}, false},
        {"gradium_phonon_40m", {"en", "fr", "de", "es", "pt"}, false},
        {"gradium_phonon_40m", {"fi"}, false, "fi"},
        {"reverb", {"en", "de", "fr", "es", "it", "pl", "pt"}, false},
        {"longcat_audiodit2", {"en", "zh"}, true},
        {"irodori_tts_v5", {"ja"}, false}, {"gigaedge_tts", {"ru"}, false}, {"kale_tts", {"en"}, false}, {"chotu_tts", {"en"}, false},
    };
    for (const Card &c : cards)
        for (const char *l : c.langs) {
            RequestInputs r = c.clip ? with_clip(l, "ref") : in(l);
            r.load_language = c.load;
            const RequestPlan p = plan_request(fam(c.family), r);
            if (!p.error.empty()) { std::printf("FAIL: %s cannot speak %s: %s\n", c.family, l, p.error.c_str()); ++failures; }
        }
}

// ABI 3 (streaming design §5.3): the load-time mode, checked before any file access.
static void load_mode() {
    const ModeChoice c0 = choose_mode(fam("cosyvoice3"), 0), c1 = choose_mode(fam("cosyvoice3"), 1),
                     c2 = choose_mode(fam("cosyvoice3"), 2);
    EXPECT(c0.error.empty() && !c0.streaming, "cosyvoice3 mode 0 is offline");
    EXPECT(c1.error.empty() && !c1.streaming, "cosyvoice3 mode 1 is offline");
    EXPECT(c2.error.find("cosyvoice3 has no streaming mode") != std::string::npos, "cosyvoice3 mode 2 is refused");
    const ModeChoice s0 = choose_mode(fam("supertonic"), 0), s1 = choose_mode(fam("supertonic"), 1),
                     s2 = choose_mode(fam("supertonic"), 2);
    EXPECT(s0.error.empty() && s0.streaming, "supertonic mode 0 streams (its default)");
    EXPECT(s1.error.empty() && !s1.streaming, "supertonic mode 1 is offline");
    EXPECT(s2.error.empty() && s2.streaming, "supertonic mode 2 streams");
    EXPECT(choose_mode(fam("supertonic"), 3).error.find("mode must be") != std::string::npos, "mode 3 is refused");
    EXPECT(choose_mode(fam("supertonic"), -1).error.find("mode must be") != std::string::npos, "mode -1 is refused");
}

// Streaming design §5.2: every family whose audio.cpp spec lists streaming opens a streaming session, except
// OmniVoice (its streaming path skips its own trim, loudness scaling and fade). Batch 3 adds four (Task 17), batch 4 the
// four whose spec lists the mode (breeze_tts, fish_audio, voxtral_tts, zipvoice; plan 2026-12-02 Global Constraints).
static void streaming_families() {
    const std::set<std::string> want = {
        "moss_tts_nano", "supertonic", "voxcpm1", "voxcpm2", "qwen3_tts", "pocket_tts", "irodori_tts", "index_tts2",
        "ming3_tts", "m5_tts_voiceclone", "m5_tts_customvoice", "zonos3", "audio8_tts", "lfm3_audio", "kokoro_tts",
        "dots_tts_soar", "dots_tts_mf", "vibevoice", "vibevoice_7b", "plapre", "lfm2_audio_en", "lfm2_audio_ja",
        "neutts", "gradium_phonon", "pocket_tts_small", "soprano_tts", "sopro_tts", "breeze_tts", "fish_audio", "voxtral_tts", "zipvoice",
        "qwen3_tts_custom", "irodori_tts_v5", "libra_tts", "chotu_tts", "gigaedge_tts", "gradium_phonon_40m"};
    std::set<std::string> got;
    const std::string names = valid_family_names();
    for (size_t at = 0; at < names.size();) {
        const size_t bar = names.find(" | ", at);
        const std::string name = names.substr(at, bar == std::string::npos ? std::string::npos : bar - at);
        if (find_family(name)->streaming) got.insert(name);
        at = bar == std::string::npos ? names.size() : bar + 3;
    }
    for (const auto &n : want) if (!got.count(n)) { std::printf("FAIL streaming_families: %s does not stream\n", n.c_str()); ++failures; }
    for (const auto &n : got) if (!want.count(n)) { std::printf("FAIL streaming_families: %s streams\n", n.c_str()); ++failures; }
    EXPECT(!fam("omnivoice").streaming, "omnivoice is offline");
}

// A language the family speaks, for a request it accepts (with load_language "de", which the sanoTTS voices are loaded as
// here): Japanese, Danish or German where it speaks only that, else English.
static const char *own_language(const std::string &name) {
    return name == "irodori_tts" || name == "irodori_tts_v5" || name == "lfm2_audio_ja" ? "ja" : name == "plapre" ? "da"
         : name == "gigaedge_tts" ? "ru" : name == "gradium_phonon_40m" || name.rfind("sanotts_", 0) == 0 ? "de" : "en";
}

// Owner (2026-12-01): every synthesis draws its own seed; a fixed one only when the process asks for it (SOKUJI_TTS_SEED:
// measurements and tests). A family whose audio.cpp session picks a random seed itself when a request names none gets
// none (audio.cpp v0.9.9: random_u32_seed / random_u64_seed when the option is absent; omnivoice keeps its session RNG,
// seeded from std::random_device; chatterbox and pocket_tts capture a fresh one at each prepare, which sk_tts_synth runs
// per request). Every other family would use a fixed default (supertonic, voxcpm1, voxcpm2, vibevoice, fireredtts3 and
// piper_tts 1234; ming3_tts 1895; m5_tts 2026; cosyvoice3 1986; dots_tts 42; magpie_tts, plapre, glm_tts, inflect_v2 and
// tiny_voca 0; sanoTTS a hash of each chunk's text; chatterbox_turbo 0, which its T3 reads as a constant; outetts 4099 or 42
// with a clip; breeze_tts 0; zipvoice 666), so it gets the caller's fresh draw.
static void seeds() {
    const std::set<std::string> own = {
        "moss_tts_nano", "qwen3_tts", "omnivoice", "pocket_tts", "irodori_tts", "index_tts2", "zonos3", "audio8_tts",
        "lfm3_audio", "chatterbox", "kokoro_tts", "miotts", "voxmel_tts", "lfm2_audio_en", "lfm2_audio_ja", "kitten_tts2",
        "neutts", "kitten_tts", "soprano_tts", "sopro_tts", "gradium_phonon", "pocket_tts_small", "fish_audio", "voxtral_tts",
        "qwen3_tts_custom", "kitten_tts_mini2", "gradium_phonon_40m", "irodori_tts_v5", "reverb", "chotu_tts"};
    for (const auto &n : own) EXPECT(find_family(n) != nullptr, "seeds: a family that draws its own seed exists");

    // SOKUJI_TTS_SEED's value.
    EXPECT(!seed_setting(nullptr).seed && seed_setting(nullptr).error.empty(), "seed setting: unset");
    EXPECT(!seed_setting("").seed && seed_setting("").error.empty(), "seed setting: empty is unset");
    EXPECT(seed_setting("0").seed == 0u && seed_setting("0").error.empty(), "seed setting: 0");
    EXPECT(seed_setting("1").seed == 1u, "seed setting: 1");
    EXPECT(seed_setting("4294967295").seed == 4294967295u, "seed setting: the largest u32");
    for (const char *bad : {"4294967296", "-1", "abc", " 5", "5 ", "5x", "0x10", "+3", "99999999999999999999"}) {
        const SeedSetting b = seed_setting(bad);
        if (b.seed || b.error.find("SOKUJI_TTS_SEED") == std::string::npos) {
            std::printf("FAIL seeds: SOKUJI_TTS_SEED=\"%s\" is not refused by name\n", bad);
            ++failures;
        }
    }

    const std::string names = valid_family_names();
    int seen = 0;
    for (size_t at = 0; at < names.size();) {
        const size_t bar = names.find(" | ", at);
        const std::string name = names.substr(at, bar == std::string::npos ? std::string::npos : bar - at);
        at = bar == std::string::npos ? names.size() : bar + 3;
        const FamilyInfo &f = fam(name.c_str());
        ++seen;
        // A plan each family accepts: its own language, a clip with a transcript where it clones.
        RequestInputs r = f.clones ? with_clip(own_language(name), "ref") : in(own_language(name));
        r.load_language = "de";
        RequestPlan p = plan_request(f, r);
        if (!p.error.empty()) { std::printf("FAIL seeds: %s: %s\n", name.c_str(), p.error.c_str()); ++failures; continue; }
        if (draws_own_seed(f) != (own.count(name) > 0)) { std::printf("FAIL seeds: %s draws_own_seed is wrong\n", name.c_str()); ++failures; }
        const std::string want = own.count(name) ? "<unset>" : kDrawText;
        if (opt(p, "seed") != want) {
            std::printf("FAIL seeds: %s sends seed %s with no fixed seed, want %s\n", name.c_str(), opt(p, "seed").c_str(), want.c_str());
            ++failures;
        }
        if (name == "chotu_tts") continue;   // it has no seed to fix, and throws on one (batch5)
        for (const uint32_t fixed : {0u, 1u, 7u, 4294967295u}) {
            r.fixed_seed = fixed;
            p = plan_request(f, r);
            // A refused plan never reaches the decoder, whatever seed it holds: the plan must go ahead, with that seed.
            if (!p.error.empty() || opt(p, "seed") != std::to_string(fixed)) {
                std::printf("FAIL seeds: %s with SOKUJI_TTS_SEED=%u: %s, seed %s\n", name.c_str(), fixed,
                            p.error.empty() ? "planned" : p.error.c_str(), opt(p, "seed").c_str());
                ++failures;
            }
        }
    }
    EXPECT(seen == 59, "seeds: every family checked");
    // Chatterbox Turbo's T3 maps seed 0 to a constant (t3_turbo_component.cpp:141): a draw is never 0, and is sent.
    EXPECT(opt(plan_request(fam("chatterbox_turbo"), in("en")), "seed") == kDrawText, "chatterbox_turbo gets the draw");
}

// The seed draw (sk_tts_synth, native 1.5.1). std::random_device can throw (no entropy device, or none it can open), and an
// exception leaving sk_tts_synth, an extern "C" function, ends the process: a source that throws still yields a seed. A
// seed SOKUJI_TTS_SEED fixes is never drawn.
static void seed_draws() {
    const auto in_range = [](uint32_t s) { return s >= 1u && s <= 0x7fffffffu; };
    // A source's bits fold into 1 to 2^31-1, never 0.
    const std::pair<uint32_t, uint32_t> folds[] = {{0u, 1u}, {1u, 2u}, {0x7ffffffeu, 0x7fffffffu}, {0x7fffffffu, 1u},
                                                   {0x80000000u, 2u}, {0xfffffffdu, 0x7fffffffu}, {0xffffffffu, 2u}};
    for (const auto &[bits, want] : folds) {
        const uint32_t got = draw_seed([bits = bits] { return bits; });
        if (got != want) { std::printf("FAIL seed_draws: bits %08x fold to %u, want %u\n", bits, got, want); ++failures; }
    }
    // A source that throws, as std::random_device does when it cannot reach an entropy device.
    const SeedSource throwing = []() -> uint32_t { throw std::runtime_error("random_device: no entropy device"); };
    std::set<uint32_t> fallback;
    bool escaped = false;
    for (int i = 0; i < 8; ++i) {
        try {
            const uint32_t s = draw_seed(throwing);
            EXPECT(in_range(s), "a source that throws: the seed is still within 1 to 2^31-1");
            fallback.insert(s);
        } catch (...) {
            escaped = true;
        }
    }
    EXPECT(!escaped, "a source that throws still yields a seed: the exception never leaves draw_seed");
    EXPECT(escaped || fallback.size() == 8, "a source that throws: one draw after another, each seed differs");
    // The library's own source, as sk_tts_synth draws.
    bool device_threw = false;
    try {
        EXPECT(in_range(draw_seed(random_device_bits)), "a draw from std::random_device is within 1 to 2^31-1");
    } catch (...) {
        device_threw = true;
    }
    EXPECT(!device_threw, "a draw from std::random_device never throws");

    // request_seed: a fixed seed is never drawn; without one, exactly one draw; a bad value refuses with no draw.
    int draws = 0;
    const auto drawer = [&draws] { ++draws; return 4242u; };
    for (const char *fixed : {"0", "7", "4294967295"}) {
        draws = 0;
        const RequestSeed r = request_seed(fixed, drawer);
        EXPECT(r.error.empty() && r.fixed_seed && std::to_string(*r.fixed_seed) == fixed, "a fixed seed is the request's");
        EXPECT(draws == 0, "a seed SOKUJI_TTS_SEED fixes is never drawn: the drawer is not called");
    }
    draws = 0;
    bool fixed_escaped = false;
    try {
        const RequestSeed r = request_seed("7", [] () -> uint32_t { throw std::runtime_error("random_device: no entropy device"); });
        EXPECT(r.error.empty() && r.fixed_seed == 7u, "a fixed seed with a drawer that would throw: the fixed seed");
    } catch (...) {
        fixed_escaped = true;
    }
    EXPECT(!fixed_escaped, "a fixed seed never reaches a drawer that would throw");
    for (const char *unset : {static_cast<const char *>(nullptr), ""}) {
        draws = 0;
        const RequestSeed r = request_seed(unset, drawer);
        EXPECT(r.error.empty() && !r.fixed_seed && r.random_seed == 4242u && draws == 1, "unset: one fresh draw");
    }
    draws = 0;
    const RequestSeed bad = request_seed("abc", drawer);
    EXPECT(bad.error.find("SOKUJI_TTS_SEED") != std::string::npos && draws == 0, "a bad value refuses the request, with no draw");
}

// Task 16: Qwen3-TTS stops at a length its text allows. Unbounded, it generates up to its checkpoint's 8192 codec
// frames (655 s); freshly loaded with the session's clip it ran away on this 17-character sentence (106-313 s of audio,
// never ending, in both modes). Its bound, about twice the measured speaking rates: 5 s, plus 0.6 s per ideograph, kana,
// hangul or digit (ASCII 0-9 and full-width U+FF10-U+FF19: a digit is read as a word or more) and 0.15 s per other
// code point, in 80 ms frames (12.5 a second), at most 2048.
static void qwen3_bound() {
    const char *runaway = "我进入大群中住着大量社交猫的生活。";   // 16 ideographs + 。 (normally 5-8 s of audio)
    const int32_t r = qwen3_max_tokens(runaway);
    EXPECT(r == 185, "qwen3 bound: 5 s + 16 x 0.6 s + 0.15 s = 14.75 s = 184.4 -> 185 frames");
    EXPECT(r <= 2048 / 8 && r >= 1.8 * 100, "the runaway sentence: far below 2048, about twice its normal 8 s (100 frames)");
    EXPECT(qwen3_max_tokens("") == 63, "empty text: the 5 s floor (62.5 -> 63 frames)");
    EXPECT(qwen3_max_tokens("Hi.") == 69, "other code points: 0.15 s each (5.45 s = 68.1 -> 69)");
    EXPECT(qwen3_max_tokens("こんにちは") == 100 && qwen3_max_tokens("カタカナ") == 93, "kana: 0.6 s each (8 s = 100; 7.4 s = 92.5 -> 93)");
    EXPECT(qwen3_max_tokens("안녕하세요") == 100, "hangul: 0.6 s each (8 s = 100 frames)");
    EXPECT(qwen3_max_tokens("𠀀") == 70, "an ideograph outside the BMP: 0.6 s (5.6 s = 70 frames)");
    EXPECT(qwen3_max_tokens("\xff\xfe") == 67, "invalid UTF-8: 0.15 s a byte, never a crash (5.3 s = 66.25 -> 67)");
    EXPECT(qwen3_max_tokens("0123456789") == 138, "ASCII digits: 0.6 s each, as an ideograph (11 s = 137.5 -> 138 frames)");
    EXPECT(qwen3_max_tokens("\xEF\xBC\x90\xEF\xBC\x91\xEF\xBC\x92\xEF\xBC\x93\xEF\xBC\x94\xEF\xBC\x95\xEF\xBC\x96\xEF\xBC\x97\xEF\xBC\x98\xEF\xBC\x99") == 138,
           "full-width digits U+FF10-U+FF19: 0.6 s each (11 s = 138 frames)");
    EXPECT(qwen3_max_tokens("/") == 65 && qwen3_max_tokens(":") == 65 && qwen3_max_tokens("\xEF\xBC\x8F") == 65 &&
               qwen3_max_tokens("\xEF\xBC\x9A") == 65,
           "the code points either side of each digit range (/ : and full-width / :) are other code points (5.15 s = 65 frames)");
    // A digit-dense sentence (30 digits, 25 other characters) is read far slower than its characters suggest: 0.15 s a
    // digit allowed 13.3 s (166 frames) for it, less than twice its reading.
    const char *phone = "Call 1-800-555-0199 or 1-888-555-0123 before 12/31/2025";
    EXPECT(qwen3_max_tokens(phone) == 335 && qwen3_max_tokens(phone) >= 14 * 12.5,
           "the digit-dense sentence: 5 s + 30 x 0.6 s + 25 x 0.15 s = 26.75 s = 335 frames, at least 14 s");

    // A long English paragraph keeps room for a slow reading of it: at 10 characters a second (slower than the app's
    // 13 a second, which covers 80 % of the measured English sentences). The 2048-frame cap (163.8 s) binds from 1059
    // other characters.
    const std::string para =
        "The committee met on Tuesday morning to review the proposal for the new railway line, which would connect the "
        "northern suburbs with the city centre in under twenty minutes. Several members raised concerns about the cost, "
        "estimated at more than four hundred million euros, and about the noise the trains would bring to quiet "
        "residential streets. The engineers replied that most of the route would run in a covered cutting, and that "
        "the stations had been designed with local residents, who had been consulted twice, so that the work could "
        "begin next spring if the regional government approves the funding before the end of the year.";
    const int32_t p = qwen3_max_tokens(para);
    const double slow_frames = static_cast<double>(para.size()) / 10.0 * 12.5;
    EXPECT(para.size() == 630, "the paragraph is long");
    EXPECT(p == 1244 && p >= 1.5 * slow_frames, "630 English characters: 5 s + 94.5 s = 99.5 s = 1244 frames, over 1.5x a slow reading (63 s)");
    const std::string half = para.substr(0, 300);
    EXPECT(qwen3_max_tokens(half) == 625 && 625 >= 1.6 * (300 / 10.0 * 12.5),
           "300 English characters: 5 s + 45 s = 50 s = 625 frames, over 1.6x a slow reading (30 s)");
    EXPECT(qwen3_max_tokens(std::string(1059, 'a')) == 2048 && qwen3_max_tokens(std::string(1058, 'a')) == 2047,
           "1059 other characters reach the 2048-frame cap (1058: 2047)");
    EXPECT(qwen3_max_tokens(std::string(10000, 'a')) == 2048, "never above 2048 frames");

    // Every request of both qwen3 cards carries it, offline or streaming; an empty text is not refused, as before.
    RequestInputs q = with_clip("zh", "ref");
    q.text = runaway;
    EXPECT(opt(plan_request(fam("qwen3_tts"), q), "max_tokens") == "185", "qwen3 offline request bound");
    q.streaming_session = true;
    EXPECT(opt(plan_request(fam("qwen3_tts"), q), "max_tokens") == "185", "qwen3 streaming request bound");
    const RequestPlan e = plan_request(fam("qwen3_tts"), with_clip("zh", "ref"));
    EXPECT(e.error.empty() && opt(e, "max_tokens") == "63", "qwen3 empty text: not refused, the floor");

    // No other family gets it (outetts gets its own bound: outetts_bound).
    const std::string names = valid_family_names();
    for (size_t at = 0; at < names.size();) {
        const size_t bar = names.find(" | ", at);
        const std::string name = names.substr(at, bar == std::string::npos ? std::string::npos : bar - at);
        at = bar == std::string::npos ? names.size() : bar + 3;
        if (name == "qwen3_tts" || name == "qwen3_tts_custom" || name == "outetts") continue;
        const FamilyInfo &f = fam(name.c_str());
        for (const bool clip : {false, true}) {
            if (!clip && f.voice_required) continue;   // a request the family takes: a language it speaks, a clip where it needs one
            RequestInputs o = clip ? with_clip(own_language(name), "ref") : in(own_language(name));
            o.load_language = "de";
            o.text = runaway;
            const RequestPlan p = plan_request(f, o);
            if (!p.error.empty() || has(p, "max_tokens")) {
                std::printf("FAIL qwen3_bound: %s (clip %d): %s\n", name.c_str(), clip, p.error.empty() ? "gets max_tokens" : p.error.c_str());
                ++failures;
            }
        }
    }
}

// Task 6 fix round 1: OuteTTS speaks a short sentence with the app's longest clip (20 s, MAX_CLIP_SECONDS) on every seed.
// audio.cpp's own budget for a chunk is max(256, 72 a word, 12 a character) + 128 tokens, plus max(128, a quarter) of
// headroom (community outetts/tokenizer.cpp:117-141, session.cpp:100-104): 512 for a short sentence, 3.4 s of audio at
// 150 tokens a second (75 DAC frames, a c1 and a c2 token each: dac.cpp's strides 8 x 5 x 4 x 2 = 320 at 24 kHz). A long
// clip slows the clone; a chunk that overran was retried in halves, and a word that still overran failed the request
// ("Hello from OuteTTS." on 4 of 6 seeds). The planner sends its own `max_tokens`, a request option audio.cpp reads as
// each chunk's generation limit (session.cpp:202-203, 787-789, 880-883): qwen3_tts's speech bound (5 s, 0.6 s per
// ideograph, kana, hangul or digit, 0.15 s per other code point) at 150 tokens a second, plus 16 a word (each word's
// text and its nine markers: word_start, features, t, energy, spectral_centroid, pitch, code, word_end and a newline;
// an ideograph, kana or hangul is a word of its own), at most 4096, audio.cpp's own largest chunk budget.
static void outetts_bound() {
    RequestInputs r = with_clip("en", "ref");
    r.text = "Hello from OuteTTS.";
    EXPECT(opt(plan_request(fam("outetts"), r), "max_tokens") == "1226",
           "outetts short sentence: 5 s + 19 x 0.15 s = 7.85 s x 150 = 1177.5 -> 1178, + 3 words x 16 = 1226");
    r.text = "The train to the airport leaves in ten minutes. Please take your bags and follow me to platform four.";
    EXPECT(opt(plan_request(fam("outetts"), r), "max_tokens") == "3327",
           "outetts long sentence: 5 s + 101 x 0.15 s = 20.15 s x 150 = 3022.5 -> 3023, + 19 words x 16 = 3327");
    RequestInputs z = with_clip("zh", "ref");
    z.text = "我进入大群中住着大量社交猫的生活。";
    EXPECT(opt(plan_request(fam("outetts"), z), "max_tokens") == "2485",
           "outetts Chinese: 5 s + 16 x 0.6 s + 0.15 s = 14.75 s x 150 = 2212.5 -> 2213, + 17 words x 16 = 2485");
    r.text = "The committee met on Tuesday morning to review the proposal for the new railway line, which would connect the "
             "northern suburbs with the city centre in under twenty minutes.";
    EXPECT(opt(plan_request(fam("outetts"), r), "max_tokens") == "4096",
           "outetts: never above 4096 (172 characters: 4620 + 29 words x 16)");
    r.text = "";
    EXPECT(opt(plan_request(fam("outetts"), r), "max_tokens") == "750", "outetts empty text: the 5 s floor, 750");

    // No other family gets one but qwen3_tts (qwen3_bound).
    const std::string names = valid_family_names();
    for (size_t at = 0; at < names.size();) {
        const size_t bar = names.find(" | ", at);
        const std::string name = names.substr(at, bar == std::string::npos ? std::string::npos : bar - at);
        at = bar == std::string::npos ? names.size() : bar + 3;
        if (name == "outetts" || name == "qwen3_tts" || name == "qwen3_tts_custom") continue;
        const FamilyInfo &f = fam(name.c_str());
        RequestInputs o = f.voice_required ? with_clip(own_language(name), "ref") : in(own_language(name));
        o.load_language = "de";
        o.text = "Hello from OuteTTS.";
        const RequestPlan p = plan_request(f, o);
        if (!p.error.empty() || has(p, "max_tokens")) {
            std::printf("FAIL outetts_bound: %s: %s\n", name.c_str(), p.error.empty() ? "gets max_tokens" : p.error.c_str());
            ++failures;
        }
    }
}

// ---- batch 4 (work/native-ggml1/batch4-facts.md, cited B4§n; plan 2026-12-02-tts-batch4.md Task 1) ----
// Five families (VieNeu deferred, kizuna-ai-lab/sokuji#911). Four clone from a clip and its transcript and need one
// (outetts, zipvoice, breeze_tts, fish_audio); voxtral_tts speaks its 20 presets and drops a clip.
static const char *const kBatch4[] = {"outetts", "voxtral_tts", "zipvoice", "breeze_tts", "fish_audio"};
static const char *const kBatch4Clip[] = {"outetts", "zipvoice", "breeze_tts", "fish_audio"};
// outetts: the spec's 23 (B4§2.1).
static const std::vector<const char *> kOuteTtsLanguages = {"ar", "be", "bn", "de", "en", "es", "fa", "fr", "hu", "it", "ja", "ka",
                                                            "ko", "lt", "lv", "nl", "pl", "pt", "ru", "sw", "ta", "uk", "zh"};
// fish_audio: the 83 of fishaudio/s2-pro's `language:` front matter, in the app's codes (jw -> jv, tl -> fil).
static const std::vector<const char *> kFishLanguages = {
    "zh", "en", "ja", "ko", "es", "pt", "ar", "ru", "fr", "de", "sv", "it", "tr", "no", "nl", "cy", "eu", "ca", "da", "gl", "ta",
    "hu", "fi", "pl", "et", "hi", "la", "ur", "th", "vi", "jv", "bn", "yo", "sl", "cs", "sw", "nn", "he", "ms", "uk", "id", "kk",
    "bg", "lv", "my", "fil", "sk", "ne", "fa", "af", "el", "bo", "hr", "ro", "sn", "mi", "yi", "am", "be", "km", "is", "az", "sd",
    "br", "sq", "ps", "mn", "ht", "ml", "sr", "sa", "te", "ka", "bs", "pa", "lt", "kn", "si", "hy", "mr", "as", "gu", "fo"};
// voxtral_tts: the spec's nine (B4§6.1).
static const std::vector<const char *> kVoxtralLanguages = {"en", "fr", "es", "de", "it", "pt", "nl", "ar", "hi"};
static bool contains(const std::string &s, const std::string &part) { return s.find(part) != std::string::npos; }

static void batch4_rows() {
    struct Row { const char *name; bool streams; bool clones; bool transcript; int rate; bool ref_text; bool voice_required; };
    const Row rows[] = {
        {"outetts", false, true, true, 24000, true, true},     {"voxtral_tts", true, false, false, 24000, false, false},
        {"zipvoice", true, true, true, 24000, true, true},     {"breeze_tts", true, true, true, 24000, true, true},
        {"fish_audio", true, true, true, 44100, true, true},
    };
    for (const Row &r : rows) {
        const FamilyInfo &f = fam(r.name);
        if (std::string(f.engine_family) != r.name || f.task != Task::Tts || f.streaming != r.streams || f.clones != r.clones ||
            f.transcript_required != r.transcript || f.default_rate != r.rate || f.sample_decode || f.accepts_do_sample ||
            f.accepts_reference_text != r.ref_text || f.voice_required != r.voice_required) {
            std::printf("FAIL batch4_rows: %s's row is not the plan's\n", r.name);
            ++failures;
        }
    }
    EXPECT(static_presets(fam("voxtral_tts")) ==
               std::vector<std::string>({"casual_male", "casual_female", "cheerful_female", "neutral_female", "neutral_male",
                                         "pt_male", "pt_female", "nl_male", "nl_female", "it_male", "it_female", "fr_male",
                                         "fr_female", "es_male", "es_female", "de_male", "de_female", "ar_male", "hi_male",
                                         "hi_female"}),
           "voxtral_tts presets: the spec's voice_id enum, casual_male first");
    for (const char *name : kBatch4Clip) {
        EXPECT(static_presets(fam(name)).empty(), "a batch-4 clip family has no static presets");
        const RequestPlan p = plan_request(fam(name), in("en"));
        if (!contains(p.error, name) || p.send_clip) { std::printf("FAIL batch4_rows: %s speaks without a clip\n", name); ++failures; }
        const RequestPlan q = plan_request(fam(name), with_preset("en", "anything"));
        if (q.error.empty()) { std::printf("FAIL batch4_rows: %s speaks a preset without a clip\n", name); ++failures; }
    }
}

// Review Focus 1: a saved custom voice with each batch-4 card.
static void batch4_clips() {
    for (const char *name : kBatch4Clip) {
        RequestPlan p = plan_request(fam(name), with_clip("en", "hello"));
        if (!p.error.empty() || !p.send_clip || opt(p, "reference_text") != "hello") {
            std::printf("FAIL batch4_clips: %s with a clip and 'hello': %s, reference_text %s\n", name, p.error.c_str(), opt(p, "reference_text").c_str());
            ++failures;
        }
        EXPECT(contains(plan_request(fam(name), with_clip("en", "")).error, "transcript"), "a batch-4 clip without its transcript is refused");
        EXPECT(std::string(name) == "outetts" || !has(p, "reference_language"), "only outetts gets reference_language");
        // A clip and a preset: the clip speaks and the preset is dropped (these families have none).
        RequestInputs both = with_clip("en", "hello");
        both.has_preset = true;
        both.preset = "anything";
        p = plan_request(fam(name), both);
        EXPECT(p.error.empty() && p.send_clip && p.cached_voice_id.empty(), "a batch-4 clip family drops a preset");
    }

    // outetts: the forced aligner's language follows the transcript's script, never the target (B4§2.3; plan Task 1).
    EXPECT(outetts_reference_language("你好，世界") == "chinese", "outetts: ideographs, no kana -> chinese");
    EXPECT(outetts_reference_language("こんにちは、世界") == "en", "outetts: kana with kanji -> en");
    EXPECT(outetts_reference_language("カタカナ") == "en", "outetts: katakana -> en");
    EXPECT(outetts_reference_language("hello") == "en", "outetts: Latin -> en");
    EXPECT(outetts_reference_language("안녕하세요") == "en", "outetts: hangul -> en");
    EXPECT(outetts_reference_language("") == "en", "outetts: empty -> en");
    EXPECT(outetts_reference_language("我叫李·明") == "chinese", "outetts: Chinese with a middle dot -> chinese");
    EXPECT(outetts_reference_language("𠀀") == "chinese", "outetts: an ideograph outside the BMP -> chinese");
    EXPECT(outetts_reference_language("\xff\xfe") == "en", "outetts: invalid UTF-8 -> en, never a crash");
    const struct { const char *target; const char *transcript; const char *want; } oute[] = {
        {"en", "你好，世界", "chinese"}, {"zh", "こんにちは、世界", "en"}, {"ja", "hello", "en"}};
    for (const auto &o : oute) {
        const RequestPlan p = plan_request(fam("outetts"), with_clip(o.target, o.transcript));
        if (!p.error.empty() || opt(p, "reference_language") != o.want || opt(p, "reference_text") != o.transcript) {
            std::printf("FAIL batch4_clips: outetts target %s, transcript %s: reference_language %s (%s), want %s\n", o.target,
                        o.transcript, opt(p, "reference_language").c_str(), p.error.c_str(), o.want);
            ++failures;
        }
    }

    // zipvoice reads a transcript's Han characters (U+4E00-U+9FA5) and ASCII letters only and drops any other letter
    // (B4§10.6, emilia_tokenizer.cpp:49-56, 173-189, 272): a transcript with one is refused, naming it.
    const FamilyInfo &zip = fam("zipvoice");
    for (const char *ok : {"hello world", "你好", "你好，世界！", "“你好”——《世界》……、。", "Hello — it’s “fine”, 100%.", "二〇二六年", ""})
        if (!transcript_problem(zip, ok).empty()) { std::printf("FAIL batch4_clips: zipvoice refuses '%s': %s\n", ok, transcript_problem(zip, ok).c_str()); ++failures; }
    const std::pair<const char *, const char *> refused[] = {
        {"こんにちは", "こ"}, {"안녕", "안"}, {"café", "é"}, {"привет", "п"}, {"hello こんにちは", "こ"}, {"你好の世界", "の"}};
    for (const auto &[text, ch] : refused) {
        const std::string why = transcript_problem(zip, text);
        if (!contains(why, "zipvoice") || !contains(why, std::string("'") + ch + "'")) {
            std::printf("FAIL batch4_clips: zipvoice transcript '%s': '%s', want it named '%s'\n", text, why.c_str(), ch);
            ++failures;
        }
    }
    EXPECT(contains(transcript_problem(zip, "ab\xff"), "zipvoice") && !contains(transcript_problem(zip, "ab\xff"), "\xff"),
           "zipvoice: an invalid UTF-8 byte is refused, and not copied into the error");
    // Byte sequences that decode to a code point only when read laxly are invalid too: overlong forms (C0 AF, E0 80 AF and
    // F0 80 80 AF all read '/'), UTF-16 surrogates (ED A0 80, U+D800) and anything past U+10FFFF (F4 90 80 80, a lead
    // byte F5). Each is refused as the invalid byte it starts with, and no byte of it is copied into the error.
    const std::pair<const char *, const char *> malformed[] = {
        {"ab\xC0\xAF", "0xC0"}, {"ab\xE0\x80\xAF", "0xE0"}, {"ab\xF0\x80\x80\xAF", "0xF0"},
        {"ab\xED\xA0\x80", "0xED"}, {"ab\xF4\x90\x80\x80", "0xF4"}, {"ab\xF5\x80\x80\x80", "0xF5"}};
    for (const auto &[text, byte] : malformed) {
        const std::string why = transcript_problem(zip, text);
        if (!contains(why, std::string("invalid UTF-8 byte ") + byte) || contains(why, std::string(text + 2, 1))) {
            std::printf("FAIL batch4_clips: zipvoice transcript with %s...: '%s', want it refused as invalid UTF-8\n", byte, why.c_str());
            ++failures;
        }
    }
    // The shortest form of each length still decodes: U+0080 is a sign, U+0800 and U+10000 letters ZipVoice cannot read
    // (named by code point, not as invalid bytes), U+1F600 an emoji.
    EXPECT(transcript_problem(zip, "ab\xC2\x80").empty(), "zipvoice: U+0080 decodes and is not a letter");
    EXPECT(contains(transcript_problem(zip, "ab\xE0\xA0\x80"), "U+0800"), "zipvoice: U+0800 decodes, a letter named by code point");
    EXPECT(contains(transcript_problem(zip, "ab\xF0\x90\x80\x80"), "U+10000"), "zipvoice: U+10000 decodes, a letter named by code point");
    EXPECT(transcript_problem(zip, "ab\xF0\x9F\x98\x80").empty(), "zipvoice: an emoji decodes and is not a letter");

    // The symbol blocks hold letters too (Unicode category L: Ω U+2126 OHM SIGN, Å U+212B, ℓ U+2113, ⁿ U+207F, ₐ U+2090,
    // Ↄ U+2183, ⸯ U+2E2F), which ZipVoice drops like any letter it cannot read: refused, named, as the others are. The
    // blocks' symbols and numbers (℃, ™, №, Ⅻ, ①, →, 〇) are not letters and pass beside text it reads.
    const std::pair<const char *, const char *> letterlike[] = {
        {"10\xE2\x84\xA6", "\xE2\x84\xA6"}, {"\xE4\xBD\xA0\xE5\xA5\xBD\xE2\x84\xA6", "\xE2\x84\xA6"},
        {"1 \xE2\x84\xAB", "\xE2\x84\xAB"}, {"5 \xE2\x84\x93", "\xE2\x84\x93"}, {"x\xE2\x81\xBF", "\xE2\x81\xBF"},
        {"x\xE2\x82\x90", "\xE2\x82\x90"}, {"\xE2\x86\x83", "\xE2\x86\x83"}, {"ab\xE2\xB8\xAF", "\xE2\xB8\xAF"}};
    for (const auto &[text, ch] : letterlike) {
        const std::string why = transcript_problem(zip, text);
        if (!contains(why, "zipvoice") || !contains(why, std::string("'") + ch + "'")) {
            std::printf("FAIL batch4_clips: zipvoice transcript '%s': '%s', want the letter '%s' named\n", text, why.c_str(), ch);
            ++failures;
        }
    }
    for (const char *ok : {"今天30℃", "TM™ №5", "Ⅻ点", "第①条 → 完", "二〇二六年"})
        if (!transcript_problem(zip, ok).empty()) { std::printf("FAIL batch4_clips: zipvoice refuses '%s': %s\n", ok, transcript_problem(zip, ok).c_str()); ++failures; }

    // A transcript with no Han character (U+4E00-U+9FA5) and no ASCII letter is dropped whole by ZipVoice's front end (an
    // "other"-only run, emilia_tokenizer.cpp:166-192, 272), so it would read nothing: refused, saying so. "" is not one of
    // them: an empty transcript is the required-transcript check's to refuse.
    for (const char *nothing : {"12345", "１２３", "!!!", "……", "   ", "Ⅻ", "℃", "〇", "\xE2\x84\xA6\xE2\x84\xA6"}) {
        const std::string why = transcript_problem(zip, nothing);
        const bool named_letter = contains(nothing, "\xE2\x84\xA6");   // Ω is a letter: named as one, which also refuses it
        if (!contains(why, "zipvoice") ||
            !(named_letter ? contains(why, "'\xE2\x84\xA6'") : contains(why, "no Chinese characters or ASCII letters"))) {
            std::printf("FAIL batch4_clips: zipvoice transcript '%s': '%s', want it refused as unreadable\n", nothing, why.c_str());
            ++failures;
        }
    }
    const RequestPlan digits = plan_request(zip, with_clip("en", "12345"));
    EXPECT(contains(digits.error, "no Chinese characters or ASCII letters"), "a zipvoice clip with a digits-only transcript is refused");
    const std::string names = valid_family_names();
    for (size_t at = 0; at < names.size();) {
        const size_t bar = names.find(" | ", at);
        const std::string name = names.substr(at, bar == std::string::npos ? std::string::npos : bar - at);
        at = bar == std::string::npos ? names.size() : bar + 3;
        if (name != "zipvoice" && !transcript_problem(fam(name.c_str()), "こんにちは café привет").empty()) {
            std::printf("FAIL batch4_clips: %s has a transcript problem\n", name.c_str());
            ++failures;
        }
    }
    const RequestPlan z = plan_request(zip, with_clip("en", "こんにちは"));
    EXPECT(contains(z.error, "zipvoice") && contains(z.error, "こ"), "a zipvoice clip with a kana transcript is refused, naming it");

    // voxtral_tts drops a clip (it throws on one, B4§6.3) and speaks a preset.
    const RequestPlan v = plan_request(fam("voxtral_tts"), with_clip("en", "hello"));
    EXPECT(v.error.empty() && !v.send_clip && !has(v, "reference_text") && v.cached_voice_id == "casual_male",
           "voxtral_tts drops a clip and its transcript, and speaks its default");
}

// Review Focus 4: a target language with a region, or outside the card's set.
static void batch4_voxtral() {
    const FamilyInfo &f = fam("voxtral_tts");
    const std::pair<const char *, const char *> by_lang[] = {
        {"pt-BR", "pt_male"}, {"fr-CA", "fr_male"}, {"en", "casual_male"}, {"en-GB", "casual_male"}, {"fr", "fr_male"},
        {"es", "es_male"},    {"de", "de_male"},    {"it", "it_male"},      {"pt", "pt_male"},       {"nl", "nl_male"},
        {"ar", "ar_male"},    {"hi", "hi_male"},    {"DE", "de_male"}};
    for (const auto &[lang, voice] : by_lang) {
        const RequestPlan p = plan_request(f, in(lang));
        if (!p.error.empty() || p.cached_voice_id != voice) {
            std::printf("FAIL batch4_voxtral: %s gives '%s' (%s), want %s\n", lang, p.cached_voice_id.c_str(), p.error.c_str(), voice);
            ++failures;
        }
    }
    EXPECT(plan_request(f, in("pt-BR")).text_language == "pt", "voxtral_tts text_language is the base code");
    EXPECT(plan_request(f, with_preset("de", "neutral_female")).cached_voice_id == "neutral_female", "voxtral_tts keeps a chosen preset");
    EXPECT(plan_request(f, with_preset("en", "hi_female")).cached_voice_id == "hi_female", "voxtral_tts keeps a preset of another language");
    for (const char *l : {"zh", "ja", "ko", "zh-tw", ""}) {
        const RequestPlan p = plan_request(f, in(l));
        if (!contains(p.error, std::string("voxtral_tts cannot speak '") + l + "'; it speaks en, fr, es, de, it, pt, nl, ar, hi")) { std::printf("FAIL batch4_voxtral: '%s' is not refused listing the nine: %s\n", l, p.error.c_str()); ++failures; }
    }
    EXPECT(!has(plan_request(f, sped("en", 1.5f)), "speed"), "voxtral_tts never gets speed (strict)");
}

static void batch4_zipvoice() {
    const FamilyInfo &f = fam("zipvoice");
    const auto clip_at = [](float speed) { RequestInputs r = with_clip("en", "hello"); r.speed = speed; return r; };
    EXPECT(!has(plan_request(f, clip_at(1.0f)), "speed"), "zipvoice: no speed at 1");
    EXPECT(opt(plan_request(f, clip_at(1.5f)), "speed") == "1.500000", "zipvoice: speed 1.5");
    EXPECT(opt(plan_request(f, clip_at(0.4f)), "speed") == "0.400000", "zipvoice: speed 0.4, not clamped");
    for (const char *l : {"en", "en-GB", "zh", "zh-TW", "ZH"})
        if (!plan_request(f, with_clip(l, "hello")).error.empty()) { std::printf("FAIL batch4_zipvoice: %s is refused\n", l); ++failures; }
    const RequestPlan ja = plan_request(f, with_clip("ja", "hello"));
    EXPECT(contains(ja.error, "zipvoice cannot speak 'ja'") && contains(ja.error, "en") && contains(ja.error, "zh"), "zipvoice refuses ja");
    // breeze_tts: zh and en (B4§3.1).
    for (const char *l : {"zh", "zh-TW", "en", "en-US"})
        if (!plan_request(fam("breeze_tts"), with_clip(l, "hello")).error.empty()) { std::printf("FAIL batch4_zipvoice: breeze %s is refused\n", l); ++failures; }
    EXPECT(contains(plan_request(fam("breeze_tts"), with_clip("ja", "hello")).error, "breeze_tts cannot speak 'ja'"), "breeze_tts refuses ja");
    // The other four never get speed: breeze_tts and voxtral_tts are strict and would throw, outetts and fish_audio declare none.
    for (const char *name : {"outetts", "breeze_tts", "fish_audio"}) {
        RequestInputs r = with_clip("en", "hello");
        r.speed = 1.5f;
        EXPECT(!has(plan_request(fam(name), r), "speed"), "speed is sent to zipvoice alone in batch 4");
    }
}

static void batch4_languages() {
    const struct { const char *name; const std::vector<const char *> *langs; } sets[] = {
        {"fish_audio", &kFishLanguages}, {"outetts", &kOuteTtsLanguages}, {"voxtral_tts", &kVoxtralLanguages}};
    EXPECT(kFishLanguages.size() == 83 && kOuteTtsLanguages.size() == 23, "the fish and outetts sets");
    for (const auto &s : sets) {
        const FamilyInfo &f = fam(s.name);
        for (const char *l : *s.langs) {
            const RequestPlan p = plan_request(f, f.clones ? with_clip(l, "hello") : in(l));
            if (!p.error.empty()) { std::printf("FAIL batch4_languages: %s cannot speak %s: %s\n", s.name, l, p.error.c_str()); ++failures; }
        }
        const RequestPlan x = plan_request(f, f.clones ? with_clip("xx", "hello") : in("xx"));
        if (!contains(x.error, std::string(s.name) + " cannot speak 'xx'; it speaks ")) {
            std::printf("FAIL batch4_languages: %s does not refuse xx: %s\n", s.name, x.error.c_str());
            ++failures;
        }
    }
    for (const char *l : {"fil", "jv", "FIL", "pt-BR", "zh-Hant-TW"})
        EXPECT(plan_request(fam("fish_audio"), with_clip(l, "hello")).error.empty(), "fish_audio speaks the app's codes, any case, with a region");
    for (const char *l : {"tl", "jw"})
        EXPECT(!plan_request(fam("fish_audio"), with_clip(l, "hello")).error.empty(), "fish_audio takes the app's codes, not the model card's");
    // outetts: the base code, read only as the aligner's fallback (B4§2.1).
    EXPECT(plan_request(fam("outetts"), with_clip("pt-BR", "olá")).text_language == "pt", "outetts text_language is the base code");
    EXPECT(plan_request(fam("outetts"), with_clip("ZH-tw", "你好")).text_language == "zh", "outetts text_language is lowercased");
}

// No plan of the five holds do_sample or language; voxtral_tts never holds reference_text. outetts, breeze_tts and zipvoice get
// the caller's draw (they would fall back to 4099/42 with a clip, 0 and 666: B4 cross-family table); fish_audio and
// voxtral_tts draw their own.
static void batch4_seed_and_leaks() {
    for (const char *name : kBatch4) {
        const FamilyInfo &f = fam(name);
        const bool own = std::string(name) == "fish_audio" || std::string(name) == "voxtral_tts";
        RequestInputs r = f.clones ? with_clip("en", "hello") : in("en");
        RequestPlan p = plan_request(f, r);
        if (!p.error.empty() || opt(p, "seed") != (own ? "<unset>" : kDrawText) || draws_own_seed(f) != own) {
            std::printf("FAIL batch4_seed_and_leaks: %s seed %s (%s)\n", name, opt(p, "seed").c_str(), p.error.c_str());
            ++failures;
        }
        EXPECT(!has(p, "do_sample") && !has(p, "language"), "batch-4 plans carry no do_sample or language");
        r.fixed_seed = 7u;
        EXPECT(opt(plan_request(f, r), "seed") == "7", "batch-4 plans take a fixed seed");
    }
    RequestInputs v = with_clip("en", "hello");
    v.has_preset = true;
    v.preset = "de_female";
    const RequestPlan p = plan_request(fam("voxtral_tts"), v);
    EXPECT(p.error.empty() && !has(p, "reference_text") && p.options.empty() && p.cached_voice_id == "de_female",
           "voxtral_tts: a clip with a preset sends the preset alone, no options");
}

// batch 5 (audio.cpp 0.9.9).
static void batch5() {
    struct Row { const char *name, *engine; bool stream, clones, transcript, ref_text, voice; int32_t rate; };
    const Row rows[] = {
        {"qwen3_tts_custom", "qwen3_tts", true, false, false, false, false, 24000},
        {"irodori_tts_v5", "irodori_tts_v5", true, true, false, false, false, 48000},
        {"libra_tts", "libra_tts", true, false, false, false, false, 24000},
        {"kitten_tts_mini2", "kitten_tts", false, false, false, false, false, 24000},
        {"kale_tts", "kale_tts", false, false, false, false, false, 24000},
        {"chotu_tts", "chotu_tts", true, false, false, false, false, 24000},
        {"gigaedge_tts", "gigaedge_tts", true, false, false, false, false, 24000},
        {"gradium_phonon_40m", "gradium_phonon", true, false, false, false, false, 24000},
        {"reverb", "reverb", false, true, true, true, false, 24000},
        {"longcat_audiodit2", "longcat_audiodit2", false, true, true, true, true, 24000}};
    for (const Row &r : rows) {
        const FamilyInfo &f = fam(r.name);
        if (std::string(f.engine_family) != r.engine || f.streaming != r.stream || f.clones != r.clones || f.transcript_required != r.transcript ||
            f.accepts_reference_text != r.ref_text || f.voice_required != r.voice || f.default_rate != r.rate) {
            std::printf("FAIL batch5: row %s\n", r.name); ++failures;
        }
    }
    // Qwen3-TTS CustomVoice: a speaker always, the language as the Base checkpoint gets it, the same length bound.
    RequestPlan p = plan_request(fam("qwen3_tts_custom"), in("zh-TW"));
    EXPECT(p.error.empty() && p.text_language == "zh" && p.cached_voice_id == "vivian" && has(p, "max_tokens"), "qwen3 custom: default speaker, language, bound");
    EXPECT(plan_request(fam("qwen3_tts_custom"), with_preset("en", "ryan")).cached_voice_id == "ryan", "qwen3 custom: the chosen speaker");
    // Languages through the option.
    EXPECT(opt(plan_request(fam("libra_tts"), in("ZH-tw")), "language") == "zh", "libra: base code");
    EXPECT(!plan_request(fam("libra_tts"), in("pl")).error.empty(), "libra refuses Polish");
    EXPECT(opt(plan_request(fam("irodori_tts_v5"), in("ja")), "language") == "ja", "irodori v5 is told ja");
    // Voices tied to a language.
    p = plan_request(fam("kitten_tts_mini2"), in("fr"));
    EXPECT(p.cached_voice_id == "fr.camille" && opt(p, "language") == "fr", "kitten mini 2: the language's default voice");
    EXPECT(plan_request(fam("kitten_tts_mini2"), with_preset("de", "en.diana")).cached_voice_id == "de.diana", "kitten mini 2: the same person in German");
    EXPECT(plan_request(fam("kitten_tts_mini2"), with_preset("fr", "en.diana")).cached_voice_id == "fr.camille", "kitten mini 2: no French Diana");
    EXPECT(plan_request(fam("kitten_tts_mini2"), with_preset("de", "de.felix")).cached_voice_id == "de.felix", "kitten mini 2: a German voice stays");
    EXPECT(!plan_request(fam("kitten_tts_mini2"), in("ja")).error.empty(), "kitten mini 2: Japanese takes phonemes only");
    EXPECT(plan_request(fam("reverb"), in("pl")).cached_voice_id == "pl_male_standard", "reverb: the language's default voice");
    EXPECT(plan_request(fam("reverb"), with_preset("pt", "en_male_angry")).cached_voice_id == "pt_female_standard", "reverb: a voice of another language gives way");
    EXPECT(plan_request(fam("reverb"), with_preset("en", "en_male_angry")).cached_voice_id == "en_male_angry", "reverb: an English voice stays");
    p = plan_request(fam("reverb"), with_clip("de", "hallo"));
    EXPECT(p.send_clip && p.cached_voice_id.empty() && opt(p, "reference_text") == "hallo", "reverb: a clip and its transcript, no preset");
    EXPECT(!plan_request(fam("reverb"), with_clip("de", "")).error.empty(), "reverb needs the clip's transcript");
    EXPECT(!plan_request(fam("longcat_audiodit2"), in("en")).error.empty(), "longcat needs a clip");
    EXPECT(!has(plan_request(fam("longcat_audiodit2"), with_clip("en", "x")), "text_normalization_language"), "longcat reads each text's own language");
    // A one-language Phonon checkpoint refuses the others; no preset name reaches it.
    RequestInputs r = in("de");
    r.load_language = "fi";
    EXPECT(!plan_request(fam("gradium_phonon_40m"), r).error.empty(), "phonon 40M fi refuses German");
    EXPECT(!plan_request(fam("gradium_phonon_40m"), in("ja")).error.empty(), "phonon 40M multilingual refuses Japanese");
    EXPECT(plan_request(fam("gradium_phonon_40m"), with_preset("de", "x")).cached_voice_id.empty(), "phonon 40M: no preset");
    // chotu_tts declares neither seed nor speed and is strict, a fixed seed included.
    r = in("en-US");
    r.fixed_seed = 7u; r.speed = 1.5f;
    p = plan_request(fam("chotu_tts"), r);
    EXPECT(p.error.empty() && p.options.empty() && p.text_language == "en", "chotu gets no option at all");
    EXPECT(needs_espeak(fam("chotu_tts")) && !needs_espeak(fam("kale_tts")), "chotu reads eSpeak's data as Kokoro does");
    r = in("en"); r.speed = 9.0f;
    EXPECT(opt(plan_request(fam("kale_tts"), r), "speed") == "4.000000", "kale: speed clamped");
    r.language = "ru";
    EXPECT(opt(plan_request(fam("gigaedge_tts"), r), "speed") == "4.000000", "gigaedge: speed clamped");
    for (const char *name : {"libra_tts", "irodori_tts_v5"})
        EXPECT(!has(plan_request(fam(name), [&] { RequestInputs q = in("ja"); q.speed = 1.3f; return q; }()), "speed"), "strict families without speed get none");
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
    batch3_rows();
    batch3_english_only();
    batch3_kitten_tiny_voca();
    batch3_speed();
    batch3_voices();
    batch3_sanotts();
    batch3_seed_and_leaks();
    load_companions();
    batch3_session_plans();
    espeak_path_buffer();
    espeak_path_too_long_windows();
    espeak_memo();
    espeak_memo_copy_checked();
    espeak_memo_warning();
    espeak_memo_variable_ours();
    espeak_beside_library();
    espeak_short_name();
    espeak_copy();
    espeak_copy_trust();
    espeak_copy_collision();
    espeak_acl();
    espeak_copy_unreadable();
    espeak_variable();
#if defined(_WIN32)
    espeak_windows_copy();
    espeak_windows_trust();
    espeak_windows_pin();
    espeak_windows_utf8_locale();
#endif
    every_card_language_maps();
    supertonic_quotes();
    load_mode();
    streaming_families();
    qwen3_bound();
    outetts_bound();
    seeds();
    seed_draws();
    batch4_rows();
    batch4_clips();
    batch4_voxtral();
    batch4_zipvoice();
    batch4_languages();
    batch4_seed_and_leaks();
    batch5();
    if (failures) { std::printf("test_tts_request: %d failure(s)\n", failures); return 1; }
    std::printf("test_tts_request: ok\n");
    return 0;
}
