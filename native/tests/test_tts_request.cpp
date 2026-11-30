// sk_tts_request: every per-family difference in what sk_tts_synth sends audio.cpp, checked without a
// model. The existing nine families' cases pin today's behaviour; the batch-1 families' values come
// from work/native-ggml1/batch1-facts.md (one section per family, file:line citations there).
#include "sk_tts_request.h"

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <set>
#include <string>
#include <vector>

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
    // 141 characters became 19.8 s of audio instead of 9.9 s on the official CLI), seed 0 keeps it repeatable; its
    // length is bounded by its text (qwen3_bound).
    RequestPlan p = plan_request(fam("qwen3_tts"), in("en"));
    EXPECT(p.error.empty() && p.text_language == "auto", "qwen3 language auto");
    EXPECT(p.options.size() == 2 && opt(p, "seed") == "0" && has(p, "max_tokens"),
           "qwen3 samples by its own default: seed and its length bound only");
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

    const char *saved = std::getenv("AUDIOCPP_ESPEAK_DATA");
    const std::string keep = saved ? saved : "";
    set_env("AUDIOCPP_ESPEAK_DATA", nullptr);
    const fs::path lib = scratch("espeak_lib");
    touch(lib / "espeak-ng-data" / "phontab");
    EXPECT(ensure_espeak_data(lib).empty(), "espeak data beside the library is accepted");
    const char *now = std::getenv("AUDIOCPP_ESPEAK_DATA");
    EXPECT(now && fs::path(now) == lib / "espeak-ng-data", "espeak data variable points at it");
    set_env("AUDIOCPP_ESPEAK_DATA", nullptr);
    const fs::path empty = scratch("espeak_none");
    const std::string err = ensure_espeak_data(empty);
    EXPECT(err.find("espeak-ng-data") != std::string::npos && err.find("phontab") != std::string::npos, "missing espeak data is named (Review Focus 3)");
    // audio.cpp reads the variable back as UTF-8 (u8path(getenv), g2p_multilingual.cpp:88-93): a library under a
    // non-ASCII folder (C:\\Users\\Jürgen\\...) must get its UTF-8 spelling, not the Windows ANSI one.
    set_env("AUDIOCPP_ESPEAK_DATA", nullptr);
    const fs::path accented = scratch("espeak_lib_J\xC3\xBCrgen");
    touch(accented / "espeak-ng-data" / "phontab");
    EXPECT(ensure_espeak_data(accented).empty(), "espeak data under a non-ASCII folder is accepted");
    const char *utf8 = std::getenv("AUDIOCPP_ESPEAK_DATA");
    EXPECT(utf8 && std::string(utf8) == (accented / "espeak-ng-data").u8string(), "the variable holds the UTF-8 path");
    set_env("AUDIOCPP_ESPEAK_DATA", "/elsewhere/espeak-ng-data");
    EXPECT(ensure_espeak_data(lib).empty() && std::string(std::getenv("AUDIOCPP_ESPEAK_DATA")) == "/elsewhere/espeak-ng-data",
           "a user's own espeak data setting is left alone (Review Focus 3)");
    set_env("AUDIOCPP_ESPEAK_DATA", saved ? keep.c_str() : nullptr);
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
// OmniVoice (its streaming path skips its own trim, loudness scaling and fade).
static void streaming_families() {
    const std::set<std::string> want = {
        "moss_tts_nano", "supertonic", "voxcpm1", "voxcpm2", "qwen3_tts", "pocket_tts", "irodori_tts", "index_tts2",
        "ming3_tts", "m5_tts_voiceclone", "m5_tts_customvoice", "zonos3", "audio8_tts", "lfm3_audio", "kokoro_tts",
        "dots_tts_soar", "dots_tts_mf", "vibevoice", "vibevoice_7b", "plapre", "lfm2_audio_en", "lfm2_audio_ja",
        "neutts"};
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

// Task 16: Qwen3-TTS stops at a length its text allows. Unbounded, it generates up to its checkpoint's 8192 codec
// frames (655 s); freshly loaded with the session's clip it ran away on this 17-character sentence (106-313 s of audio,
// never ending, in both modes). Its bound, about twice the measured speaking rates: 5 s, plus 0.6 s per ideograph, kana
// or hangul and 0.15 s per other code point, in 80 ms frames (12.5 a second), at most 2048.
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

    // No other family gets it.
    const std::string names = valid_family_names();
    for (size_t at = 0; at < names.size();) {
        const size_t bar = names.find(" | ", at);
        const std::string name = names.substr(at, bar == std::string::npos ? std::string::npos : bar - at);
        at = bar == std::string::npos ? names.size() : bar + 3;
        if (name == "qwen3_tts") continue;
        for (const bool clip : {false, true}) {
            RequestInputs o = clip ? with_clip("en", "ref") : in("en");
            o.text = runaway;
            if (has(plan_request(fam(name.c_str()), o), "max_tokens")) {
                std::printf("FAIL qwen3_bound: %s gets max_tokens\n", name.c_str());
                ++failures;
            }
        }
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
    every_card_language_maps();
    supertonic_quotes();
    load_mode();
    streaming_families();
    qwen3_bound();
    if (failures) { std::printf("test_tts_request: %d failure(s)\n", failures); return 1; }
    std::printf("test_tts_request: ok\n");
    return 0;
}
