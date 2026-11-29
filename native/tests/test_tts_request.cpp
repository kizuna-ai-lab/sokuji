// sk_tts_request: every per-family difference in what sk_tts_synth sends audio.cpp, checked without a
// model. The existing nine families' cases pin today's behaviour; the batch-1 families' values come
// from work/native-ggml1/batch1-facts.md (one section per family, file:line citations there).
#include "sk_tts_request.h"

#include <cstdio>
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
    // qwen3_tts: any language becomes "auto"; do_sample off, seed 0; a transcript rides with a clip.
    RequestPlan p = plan_request(fam("qwen3_tts"), in("en"));
    EXPECT(p.error.empty() && p.text_language == "auto", "qwen3 language auto");
    EXPECT(p.options.size() == 2 && opt(p, "do_sample") == "false" && opt(p, "seed") == "0", "qwen3 options");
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
    every_card_language_maps();
    supertonic_quotes();
    if (failures) { std::printf("test_tts_request: %d failure(s)\n", failures); return 1; }
    std::printf("test_tts_request: ok\n");
    return 0;
}
