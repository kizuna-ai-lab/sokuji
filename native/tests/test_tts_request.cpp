// sk_tts_request: every per-family difference in what sk_tts_synth sends audio.cpp, checked without a
// model. The existing nine families' cases pin today's behaviour; the batch-1 families' values come
// from work/native-ggml1/batch1-facts.md (one section per family, file:line citations there).
#include "sk_tts_request.h"

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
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

// Load-time plans for batch 3 (plan Task 2). kitten_tts, inflect_v2, piper_tts and sanotts never read AUDIOCPP_ESPEAK_DATA:
// each builds its eSpeak path from the session option <engine_family>.espeak_data_path, with std::filesystem::path(std::string)
// (kitten_tts/session.cpp:30-33; batch3-facts-a, cross-family eSpeak note).
static fs::path scratch_u8(const char *utf8_name) {   // scratch(), the name taken as UTF-8 on every platform
    const fs::path d = fs::temp_directory_path() / fs::u8path(std::string("sk_tts_request_") + utf8_name);
    std::error_code ec;
    fs::remove_all(d, ec);
    fs::create_directories(d);
    return d;
}
static std::string sopt(const SessionPlan &s, const std::string &k) { auto it = s.options.find(k); return it == s.options.end() ? "" : it->second; }
static bool same_file(const std::string &spelled, const fs::path &p) {   // how the family's session reads `spelled` back
    std::error_code ec;
    return !spelled.empty() && fs::equivalent(fs::path(spelled), p, ec);
}
// Both readers of an espeak_data_path value. The family's session: std::filesystem::path(value) must be the data folder, still
// named espeak-ng-data (audio.cpp refuses any other name, espeak_phonemizer.cpp:159-164). eSpeak-ng: it is handed the UTF-8
// spelling of that folder's parent (espeak_phonemizer.cpp:105-107) and opens it with the CRT's narrow stat (speech.c:247-259),
// so on Windows that spelling must read back as the parent (Review Focus 2).
static void expect_reaches_espeak_data(const std::string &value, const fs::path &data, const char *what) {
    EXPECT(same_file(value, data), what);
    EXPECT(fs::path(value).filename() == "espeak-ng-data", "the eSpeak data folder keeps its name, espeak-ng-data");
#if defined(_WIN32)
    const fs::path parent = fs::path(value).parent_path();
    EXPECT(fs::path(parent.u8string()).native() == parent.native(), "eSpeak-ng reads the parent folder's UTF-8 spelling back (Review Focus 2)");
#endif
}
struct EspeakRow { const char *name; const char *key; };
static const EspeakRow kEspeakRows[] = {{"kitten_tts", "kitten_tts.espeak_data_path"}, {"inflect_v2", "inflect_v2.espeak_data_path"},
                                        {"piper_tts", "piper_tts.espeak_data_path"}, {"sanotts_nano", "sanotts.espeak_data_path"},
                                        {"sanotts_piperlite", "sanotts.espeak_data_path"}};

static void batch3_session_plans() {
    const fs::path lib = scratch("b3_espeak_lib");
    touch(lib / "espeak-ng-data" / "phontab");
    const fs::path none = scratch("b3_espeak_none");
    const fs::path model = lib / "m.gguf";   // never read by these rows

    for (const EspeakRow &r : kEspeakRows) {
        SessionPlan s = plan_session(fam(r.name), session(model, lib, "de"));
        EXPECT(s.error.empty() && s.options.size() == 1 && s.options.count(r.key) == 1, "an eSpeak family gets exactly its espeak_data_path");
        expect_reaches_espeak_data(sopt(s, r.key), lib / "espeak-ng-data", "espeak_data_path reaches the library's eSpeak data");
        s = plan_session(fam(r.name), session(model, none, "de"));
        EXPECT(s.error.find(r.name) != std::string::npos && s.error.find("espeak-ng-data") != std::string::npos &&
                   s.error.find("phontab") != std::string::npos && s.options.empty(),
               "missing eSpeak data is refused, naming the family, espeak-ng-data and phontab");
    }

    // Review Focus 2: a library folder outside the ASCII range (C:\Users\Jürgen\..., C:\Users\日本\...). Windows reads the option in
    // its ANSI code page, and eSpeak-ng the parent's UTF-8 spelling: the value must reach that folder for both, or the load is
    // refused naming it; never a path that points elsewhere.
    for (const char *folder : {"espeak_lib_J\xC3\xBCrgen", "espeak_lib_\xE6\x97\xA5\xE6\x9C\xAC"}) {
        const fs::path dir = scratch_u8(folder);
        const fs::path data = dir / "espeak-ng-data";
        touch(data / "phontab");
        for (const EspeakRow &r : kEspeakRows) {
            const SessionPlan s = plan_session(fam(r.name), session(dir / "m.gguf", dir, "de"));
            if (s.error.empty()) {
                expect_reaches_espeak_data(sopt(s, r.key), data, "a non-ASCII library folder's spelling reaches it (Review Focus 2)");
            } else {
                EXPECT(s.error.find(folder) != std::string::npos && s.options.empty(), "a folder Windows cannot spell is refused, named (Review Focus 2)");
            }
#if !defined(_WIN32)
            EXPECT(s.error.empty() && sopt(s, r.key) == data.string(), "POSIX passes the folder's own bytes");
#endif
        }
        const std::string spelled = narrow_spelling(data);
        if (!spelled.empty()) expect_reaches_espeak_data(spelled, data, "narrow_spelling never names another folder");
    }
    EXPECT(narrow_spelling(lib) == lib.string() && narrow_spelling(lib / "espeak-ng-data") == (lib / "espeak-ng-data").string(),
           "an ASCII folder is spelled as path::string()");

    // The user's AUDIOCPP_ESPEAK_DATA is Kokoro's alone: these families always get the library's own data.
    const char *saved = std::getenv("AUDIOCPP_ESPEAK_DATA");
    const std::string keep = saved ? saved : "";
    set_env("AUDIOCPP_ESPEAK_DATA", "/elsewhere");
    EXPECT(same_file(sopt(plan_session(fam("kitten_tts"), session(model, lib)), "kitten_tts.espeak_data_path"), lib / "espeak-ng-data"),
           "AUDIOCPP_ESPEAK_DATA does not move kitten_tts's eSpeak data");
    set_env("AUDIOCPP_ESPEAK_DATA", saved ? keep.c_str() : nullptr);

    // Review Focus 4: a sanoTTS voice speaks the language it was loaded as, so the load needs it.
    for (const char *name : {"sanotts_nano", "sanotts_piperlite"}) {
        for (const char *bad : {"", "xx"}) {
            const SessionPlan s = plan_session(fam(name), session(model, lib, bad));
            EXPECT(s.error == std::string(name) + " needs its voice's language in sk_tts_options.language" && s.options.empty(),
                   "sanotts without a voice language is refused (Review Focus 4)");
        }
        for (const char *good : {"de", "DE"})
            EXPECT(plan_session(fam(name), session(model, lib, good)).error.empty(), "sanotts de / DE plans");
    }
    for (const char *l : {"en", "vi", "id", "cs", "de", "es", "fr", "it", "pt", "ro", "ru", "tr", "ne", "hi"})
        EXPECT(plan_session(fam("sanotts_piperlite"), session(model, lib, l)).error.empty(), "every sanotts voice language plans");
    EXPECT(plan_session(fam("kitten_tts"), session(model, lib, "")).error.empty(), "only sanotts reads the load language");

    // Sopro encodes a session's clip once instead of on every synth (A§6.7); the other batch-3 rows add nothing.
    const SessionPlan sopro = plan_session(fam("sopro_tts"), session(model, none));
    EXPECT(sopro.error.empty() && sopro.options == (std::map<std::string, std::string>{{"sopro_tts.voice_cache_slots", "1"}}),
           "sopro caches its voice");
    for (const char *name : {"soprano_tts", "tiny_voca", "gradium_phonon", "pocket_tts_small", "chatterbox_turbo"}) {
        const SessionPlan s = plan_session(fam(name), session(model, none));
        EXPECT(s.error.empty() && s.options.empty(), "a batch-3 family without eSpeak has an empty session plan");
    }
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
    struct Row { const char *name; const char *engine; bool clones; int rate; bool voice_required; };
    const Row rows[] = {
        {"kitten_tts", "kitten_tts", false, 24000, false},     {"inflect_v2", "inflect_v2", false, 24000, false},
        {"piper_tts", "piper_tts", false, 22050, false},       {"sanotts_nano", "sanotts", false, 24000, false},
        {"sanotts_piperlite", "sanotts", false, 22050, false}, {"soprano_tts", "soprano_tts", false, 32000, false},
        {"sopro_tts", "sopro_tts", true, 24000, true},         {"tiny_voca", "tiny_voca", false, 24000, false},
        {"gradium_phonon", "gradium_phonon", false, 24000, false}, {"pocket_tts_small", "pocket_tts_small", true, 24000, false},
        {"chatterbox_turbo", "chatterbox_turbo", false, 24000, false},
    };
    for (const Row &r : rows) {
        const FamilyInfo &f = fam(r.name);
        EXPECT(std::string(f.engine_family) == r.engine, "batch3 engine family");
        EXPECT(f.task == Task::Tts && !f.streaming && !f.transcript_required && !f.sample_decode && !f.accepts_do_sample &&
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
    EXPECT(p.options.size() == 1 && opt(p, "seed") == "0", "kitten_tts speed 1: seed only");
    p = plan_request(fam("kitten_tts"), sped("en", 1.2f));
    EXPECT(p.options.size() == 2 && opt(p, "seed") == "0" && opt(p, "speed") == "1.200000", "kitten_tts speed 1.2");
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
        EXPECT(opt(p, "seed") == (std::string(name) == "chatterbox_turbo" ? "1" : "0"), "batch3 seed");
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
    };
    for (const Card &c : cards)
        for (const char *l : c.langs) {
            RequestInputs r = c.clip ? with_clip(l, "ref") : in(l);
            r.load_language = c.load;
            const RequestPlan p = plan_request(fam(c.family), r);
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
    batch3_rows();
    batch3_english_only();
    batch3_kitten_tiny_voca();
    batch3_speed();
    batch3_voices();
    batch3_sanotts();
    batch3_seed_and_leaks();
    load_companions();
    batch3_session_plans();
    every_card_language_maps();
    supertonic_quotes();
    if (failures) { std::printf("test_tts_request: %d failure(s)\n", failures); return 1; }
    std::printf("test_tts_request: ok\n");
    return 0;
}
