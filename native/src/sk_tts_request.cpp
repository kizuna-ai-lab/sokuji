#include "sk_tts_request.h"

#include <algorithm>
#include <cctype>
#include <cstring>

namespace sk::tts {
namespace {

// The nine families shipped before batch 1 keep the flags they always had (the history of each value is
// in the comment block above this table's old home, git show 0e1509e58:native/src/sk_tts.cpp, lines 68-125):
// streaming = omnivoice, supertonic, voxcpm1, voxcpm2; transcript_required = omnivoice, qwen3_tts;
// sample_decode = moss_tts_nano (Ruling R23); irodori_tts is the one strict-options family.
// The batch-1 rows come from work/native-ggml1/batch1-facts.md, "Fills" of each family's section. All of
// them are offline: five publish audio through a push sink sk_tts does not install (facts §0.2).
constexpr FamilyInfo kFamilies[] = {
    // name                    engine_family   task               strm   clones transcr rate   sample do_smp ref_txt voice_req
    {"moss_tts_nano",        "moss_tts_nano", Task::Tts,          false, true,  false,  48000, true,  true,  true,  false},
    {"qwen3_tts",            "qwen3_tts",     Task::Tts,          false, true,  true,   24000, false, true,  true,  false},
    {"omnivoice",            "omnivoice",     Task::Tts,          true,  true,  true,   24000, false, true,  true,  false},
    {"pocket_tts",           "pocket_tts",    Task::Tts,          false, true,  false,  24000, false, true,  true,  false},
    {"supertonic",           "supertonic",    Task::Tts,          true,  false, false,  44100, false, true,  true,  false},
    {"voxcpm1",              "voxcpm1",       Task::Tts,          true,  true,  false,  16000, false, true,  true,  false},
    {"voxcpm2",              "voxcpm2",       Task::Tts,          true,  true,  false,  48000, false, true,  true,  false},
    {"irodori_tts",          "irodori_tts",   Task::Tts,          false, true,  false,  48000, false, false, false, false},
    {"index_tts2",           "index_tts2",    Task::Tts,          false, true,  false,  22050, false, true,  true,  false},
    // batch 1 (facts §1-§7)
    {"ming3_tts",            "ming3_tts",     Task::Tts,          false, true,  false,  44100, false, false, true,  false},
    {"m5_tts_voiceclone",    "m5_tts",        Task::Tts,          false, true,  true,   24000, false, false, true,  true},
    {"m5_tts_customvoice",   "m5_tts",        Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"cosyvoice3",           "cosyvoice3",    Task::Tts,          false, true,  false,  24000, false, false, true,  true},
    {"zonos3",               "zonos3",        Task::Tts,          false, true,  false,  44100, false, false, false, false},
    {"audio8_tts",           "audio8_tts",    Task::Tts,          false, true,  true,   44100, false, false, true,  false},
    {"fireredtts3_base",     "fireredtts3",   Task::VoiceCloning, false, true,  false,  24000, false, false, true,  true},
    {"fireredtts3_instruct", "fireredtts3",   Task::Tts,          false, true,  false,  24000, false, false, true,  true},
    {"lfm3_audio",           "lfm3_audio",    Task::Tts,          false, false, false,  24000, false, false, false, false},
};

std::string lower(std::string_view s) {
    std::string out(s);
    std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

bool is(const FamilyInfo &f, const char *name) { return std::strcmp(f.name, name) == 0; }

struct Pair { const char *iso; const char *value; };

const char *lookup(const Pair *table, size_t n, const std::string &code) {
    for (size_t i = 0; i < n; ++i)
        if (code == table[i].iso) return table[i].value;
    return nullptr;
}

std::string spoken(const Pair *table, size_t n) {
    std::string out;
    for (size_t i = 0; i < n; ++i) { if (!out.empty()) out += ", "; out += table[i].iso; }
    return out;
}

// ming3_tts reads text_input.language and accepts these (prompt.cpp:88-98); anything else is written into
// the prompt raw ("Target language: it."), so it is blanked instead (facts §1.3).
constexpr Pair kMing3[] = {{"zh", "zh"}, {"en", "en"}, {"ja", "ja"}, {"ko", "ko"}, {"de", "de"}, {"fr", "fr"},
                           {"es", "es"}, {"yue", "yue"}};
// m5_tts: text_input.language, exact case-sensitive tags, anything else throws (session.cpp:26-37; facts §2.3).
constexpr Pair kM5[] = {{"zh", "zh"}, {"yue", "yue"}, {"zh-sichuan", "zh-Sichuan"}, {"en", "en"}, {"de", "de"},
                        {"fr", "fr"}, {"ja", "ja"}, {"ko", "ko"}};
// zonos3: the request option only; it throws for anything outside its grammar list (textnorm.cpp:78-89).
constexpr Pair kZonos3[] = {{"en", "en"}, {"fr", "fr"}, {"de", "de"}, {"es", "es"}, {"it", "it"}, {"pt", "pt"},
                            {"ja", "ja"}, {"zh", "zh"}, {"ko", "ko"}};
// fireredtts3: full names; Base throws on anything but an exact tag (tokenizer_text.cpp:20-78), Instruct
// only picks text normalisation from it (facts §6.3).
constexpr Pair kFireRed[] = {
    {"zh", "Chinese"},  {"en", "English"},   {"yue", "Cantonese"}, {"ja", "Japanese"},  {"ko", "Korean"},
    {"es", "Spanish"},  {"fr", "French"},    {"ru", "Russian"},    {"ar", "Arabic"},    {"tr", "Turkish"},
    {"id", "Indonesian"}, {"pt", "Portuguese"}, {"it", "Italian"}, {"nl", "Dutch"},    {"vi", "Vietnamese"},
    {"de", "German"},   {"uk", "Ukrainian"}, {"th", "Thai"},       {"pl", "Polish"},    {"ro", "Romanian"},
    {"el", "Greek"},    {"cs", "Czech"},     {"fi", "Finnish"},    {"hi", "Hindi"}};
// lfm3_audio: text_input.language, 18 codes or "auto"; any other value throws (prompt.cpp:109-207).
constexpr Pair kLfm3[] = {{"en", "en"}, {"ar", "ar"}, {"da", "da"}, {"de", "de"}, {"el", "el"}, {"es", "es"},
                          {"fi", "fi"}, {"fr", "fr"}, {"he", "he"}, {"it", "it"}, {"ja", "ja"}, {"ko", "ko"},
                          {"nl", "nl"}, {"pl", "pl"}, {"pt", "pt"}, {"sv", "sv"}, {"tr", "tr"}, {"zh", "zh"}};

#define TABLE(t) t, sizeof(t) / sizeof((t)[0])

}  // namespace

const FamilyInfo *find_family(std::string_view name) {
    for (const auto &f : kFamilies)
        if (name == f.name) return &f;
    return nullptr;
}

std::string valid_family_names() {
    std::string out;
    for (const auto &f : kFamilies) { if (!out.empty()) out += " | "; out += f.name; }
    return out;
}

std::vector<std::string> static_presets(const FamilyInfo &f) {
    if (is(f, "ming3_tts")) return {"US_Emma", "US_James", "UK_George", "UK_Charlotte"};   // ming3_tts.json:138-148
    if (is(f, "m5_tts_customvoice")) return {"1"};                                        // m5_tts.json:137-146
    if (is(f, "lfm3_audio")) {
        // lfm3_audio.json ui.builtin_voices, the default (ui.default_voice) moved to the front.
        static const char *slugs[] = {"arabic", "danish", "german", "greek", "british_english", "american_english",
                                      "finnish", "french", "hebrew", "italian", "japanese", "korean", "dutch",
                                      "polish", "portuguese", "spanish", "swedish", "turkish", "chinese"};
        std::vector<std::string> out{"american_english_female"};
        for (const char *s : slugs)
            for (const char *g : {"_female", "_male"}) {
                std::string v = std::string(s) + g;
                if (v != out.front()) out.push_back(v);
            }
        return out;
    }
    return {};
}

std::string prepare_text(const FamilyInfo &f, std::string_view text) {
    std::string out(text);
    if (!is(f, "supertonic")) return out;
    static const std::pair<const char *, const char *> map[] = {
        {"\xE2\x80\x9E", "\""}, {"\xE2\x80\x9F", "\""}, {"\xC2\xAB", "\""}, {"\xC2\xBB", "\""},   // „ ‟ « »
        {"\xE2\x80\x9A", "'"}, {"\xE2\x80\xB9", "'"}, {"\xE2\x80\xBA", "'"},                       // ‚ ‹ ›
    };
    for (const auto &[from, to] : map)
        for (size_t pos = 0; (pos = out.find(from, pos)) != std::string::npos; pos += std::strlen(to))
            out.replace(pos, std::strlen(from), to);
    return out;
}

RequestPlan plan_request(const FamilyInfo &f, const RequestInputs &in) {
    RequestPlan p;
    const std::string code = lower(in.language);
    p.text_language = std::string(in.language);

    // --- language ---
    if (is(f, "qwen3_tts")) {
        // Ruling R14(s4): the talker keys its language table by full names baked into the GGUF; "auto"
        // skips that lookup, and every ISO code the app sends would otherwise throw.
        p.text_language = "auto";
    } else if (is(f, "irodori_tts")) {
        p.options["language"] = "ja";   // Japanese only; anything else throws in irodori itself
    } else if (is(f, "index_tts2")) {
        if (!in.language.empty()) p.options["language"] = code;   // unset, the 2.5 tokenizer labels Japanese as zh
    } else if (is(f, "ming3_tts")) {
        const char *v = lookup(TABLE(kMing3), code);
        p.text_language = v ? v : "";
    } else if (f.engine_family == std::string_view("m5_tts")) {
        const char *v = lookup(TABLE(kM5), code);
        if (!v) { p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + spoken(TABLE(kM5)); return p; }
        p.text_language = v;
    } else if (is(f, "zonos3")) {
        const char *v = lookup(TABLE(kZonos3), code);
        if (!v) { p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + spoken(TABLE(kZonos3)); return p; }
        p.options["language"] = v;
    } else if (f.engine_family == std::string_view("fireredtts3")) {
        const char *v = lookup(TABLE(kFireRed), code);
        if (!v) { p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + spoken(TABLE(kFireRed)); return p; }
        p.options["language"] = v;
    } else if (is(f, "lfm3_audio")) {
        const char *v = lookup(TABLE(kLfm3), code);
        p.text_language = v ? v : "auto";
    }

    // --- voice ---
    p.send_clip = in.has_clone && f.clones;   // a clip for a family that refuses clips is dropped
    if (p.send_clip) {
        if (f.transcript_required && in.ref_text.empty()) {
            p.error = std::string(f.name) + " needs the reference clip's transcript";
            return p;
        }
        if (is(f, "cosyvoice3")) {
            // zero_shot aligns the transcript with the clip's speech tokens; without one, cross_lingual
            // uses the clip's speaker only (session.cpp:318-338; facts §3.6).
            p.options["template_name"] = in.ref_text.empty() ? "cross_lingual" : "zero_shot";
        }
        if (!in.ref_text.empty() && f.accepts_reference_text) p.options["reference_text"] = std::string(in.ref_text);
    } else if (in.has_preset) {
        if (is(f, "ming3_tts")) {
            // Ming selects a built-in voice by template + voice id and never reads cached_voice_id (facts §1.6).
            p.options["template_name"] = "ip";
            p.options["voice_id"] = std::string(in.preset);
        } else {
            p.cached_voice_id = std::string(in.preset);
        }
    }
    if (f.voice_required && !p.send_clip) {
        p.error = std::string(f.name) + " cannot speak without a reference voice clip";
        return p;
    }

    // --- family quirks ---
    if (is(f, "supertonic") && in.speed != 1.0f) p.options["speaking_rate"] = std::to_string(in.speed);
    // VoxCPM2's streaming path rejects its own retry default (voxcpm2/generator.cpp).
    if (is(f, "voxcpm2") && in.streaming_session) p.options["retry_badcase"] = "false";

    // Ruling R7(s4): deterministic synthesis — a fixed seed for every family; argmax vs. sample only for
    // the stop decision, and only where the family's spec declares the option.
    if (f.accepts_do_sample) p.options["do_sample"] = f.sample_decode ? "true" : "false";
    p.options["seed"] = "0";
    return p;
}

}  // namespace sk::tts
