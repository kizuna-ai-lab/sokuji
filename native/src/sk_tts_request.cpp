#include "sk_tts_request.h"

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <cstring>
#include <iterator>

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef NOMINMAX
#    define NOMINMAX   // clamped() below calls std::min / std::max
#  endif
#  include <windows.h>
#endif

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
    // batch 2 (work/native-ggml1/batch2-facts.md, "Fills" of A§1-§6 and B§1, §3, §5). All offline (A cross-family, B§0.2).
    {"chatterbox",           "chatterbox",    Task::Tts,          false, true,  false,  24000, false, true,  false, true},
    {"magpie_tts",           "magpie_tts",    Task::Tts,          false, false, false,  22050, false, false, false, false},
    {"kokoro_tts",           "kokoro_tts",    Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"miotts",               "miotts",        Task::Tts,          false, true,  false,  44100, false, true,  false, true},
    // dots.tts: bare synthesis is "random-voice sampling, only meaningful on a fine-tuned single-speaker checkpoint"
    // (studio-dots-ai/dots.tts README), so a clip is required.
    // SOAR with a clip and its transcript fails from a session's second utterance on ("Cannot allocate
    // dots_tts.flow.prefix persistent tensors": its DiT prefix cache, flow_soar.cpp:79-108; Vulkan on GB10 and an
    // RTX 4070), so it clones from the clip alone and never gets the transcript. MeanFlow takes it.
    {"dots_tts_soar",        "dots_tts",      Task::Tts,          false, true,  false,  48000, false, false, false, true},
    {"dots_tts_mf",          "dots_tts",      Task::Tts,          false, true,  false,  48000, false, false, true,  true},
    {"vibevoice",            "vibevoice",     Task::Tts,          false, true,  false,  24000, false, true,  false, false},
    // The 7B checkpoint under its own name, so the catalog can keep it off the CPU (owner, card f2231f4c).
    {"vibevoice_7b",         "vibevoice",     Task::Tts,          false, true,  false,  24000, false, true,  false, false},
    {"voxmel_tts",           "voxmel_tts",    Task::Tts,          false, true,  true,   24000, false, false, true,  false},
    {"plapre",               "plapre",        Task::Tts,          false, true,  false,  24000, false, false, true,  false},
    {"lfm2_audio_en",        "lfm2_audio",    Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"lfm2_audio_ja",        "lfm2_audio",    Task::Tts,          false, false, false,  24000, false, false, false, false},
    // batch 2, kept by the owner (card 71b1aa15; B§2, §4, §6): glm_tts needs a clip and its transcript, kitten_tts2 a
    // transcript with a clip; neutts never clones.
    {"glm_tts",              "glm_tts",       Task::Tts,          false, true,  true,   24000, false, false, true,  true},
    {"kitten_tts2",          "kitten_tts2",   Task::Tts,          false, true,  true,   24000, false, false, true,  false},
    {"neutts",               "neutts",        Task::Tts,          false, false, false,  24000, false, false, false, false},
    // batch 3 (work/native-ggml1/batch3-facts-a.md A§1-§6 and batch3-facts-b.md B§1-§4, "Fills"). All offline, none samples or takes
    // reference_text. sanoTTS has two names, one per graph, so caps.sample_rate is exact: the nano voices speak at 24 kHz, the
    // piperlite ones at 22.05 kHz (A§4.1); tiers and the op recording key on engine_family `sanotts`.
    {"kitten_tts",           "kitten_tts",    Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"inflect_v2",           "inflect_v2",    Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"piper_tts",            "piper_tts",     Task::Tts,          false, false, false,  22050, false, false, false, false},
    {"sanotts_nano",         "sanotts",       Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"sanotts_piperlite",    "sanotts",       Task::Tts,          false, false, false,  22050, false, false, false, false},
    {"soprano_tts",          "soprano_tts",   Task::Tts,          false, false, false,  32000, false, false, false, false},
    {"sopro_tts",            "sopro_tts",     Task::Tts,          false, true,  false,  24000, false, false, false, true},
    {"tiny_voca",            "tiny_voca",     Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"gradium_phonon",       "gradium_phonon", Task::Tts,         false, false, false,  24000, false, false, false, false},
    {"pocket_tts_small",     "pocket_tts_small", Task::Tts,       false, true,  false,  24000, false, false, false, false},
    {"chatterbox_turbo",     "chatterbox_turbo", Task::Tts,       false, false, false,  24000, false, false, false, false},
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

// chatterbox: text_input.language, cut at the first '-' and lower-cased; anything else throws (text_tokenizer.cpp:406-416; A§1.3).
constexpr Pair kChatterbox[] = {{"ar", "ar"}, {"da", "da"}, {"de", "de"}, {"el", "el"}, {"en", "en"}, {"es", "es"},
                                {"fi", "fi"}, {"fr", "fr"}, {"hi", "hi"}, {"it", "it"}, {"ko", "ko"}, {"ms", "ms"},
                                {"nl", "nl"}, {"no", "no"}, {"pl", "pl"}, {"pt", "pt"}, {"sv", "sv"}, {"sw", "sw"},
                                {"tr", "tr"}};
// magpie_tts: text_input.language; ar becomes ar-MSA, pt pt-BR in its own normaliser; anything else throws (A§2.3).
constexpr Pair kMagpie[] = {{"ar", "ar"}, {"de", "de"}, {"en", "en"}, {"es", "es"}, {"fr", "fr"}, {"hi", "hi"},
                            {"it", "it"}, {"ko", "ko"}, {"pt", "pt"}, {"vi", "vi"}, {"zh", "zh"}};
// kokoro_tts: the first voice's letter decides the language and must agree with any language sent
// (frontend.cpp:98-144; A§3.6), so no language is sent and the voice follows the session's language.
// The default voice per language is ours (A§3.6); the spec names only af_heart. ja needs MeCab + UniDic.
struct KokoroLang { const char *iso; const char *letters; const char *voice; };
constexpr KokoroLang kKokoro[] = {{"en", "ab", "af_heart"}, {"es", "e", "ef_dora"}, {"fr", "f", "ff_siwis"},
                                  {"hi", "h", "hf_alpha"},  {"it", "i", "if_sara"}, {"pt", "p", "pf_dora"},
                                  {"zh", "z", "zf_xiaobei"}};
// Families that never read a language: any code outside the card's languages is refused here, so a
// misconfigured session fails clearly instead of reading the text as another language (plan Task 1).
constexpr Pair kEnJa[] = {{"en", "en"}, {"ja", "ja"}};
constexpr Pair kEnZh[] = {{"en", "en"}, {"zh", "zh"}};
constexpr Pair kDa[] = {{"da", "da"}};
constexpr Pair kZhEn[] = {{"zh", "zh"}, {"en", "en"}};
constexpr Pair kEn[] = {{"en", "en"}};
// kitten_tts2 has no language switch: the voice carries the accent (B§4.3). Our default voice per language, from the
// 124 in its voices.json (the language-named ones where it has one, else a neutral narrator).
constexpr Pair kKitten[] = {
    {"en", "Bruno"}, {"ar", "Arabic"}, {"zh", "Chinese"}, {"fr", "French"}, {"de", "German"}, {"hi", "Hindi"},
    {"it", "Italian"}, {"pt", "Portuguese"}, {"ru", "Russian"}, {"es", "Spanish"}, {"nl", "DutchWeatherPresenter"},
    {"id", "IndonesianNewsAnchor"}, {"ja", "JapaneseTrainConductor"}, {"ko", "KoreanNewsAnchor"},
    {"pl", "PolishNewsAnchor"}, {"tr", "TurkishNewsAnchor"}};

// sopro_tts: text_language, exactly these four; its pt is European Portuguese (A§6.3).
constexpr Pair kSopro[] = {{"en", "en"}, {"pt", "pt"}, {"fr", "fr"}, {"de", "de"}};

#define TABLE(t) t, sizeof(t) / sizeof((t)[0])

// The language part of a code: "pt-BR" → "pt".
std::string base_language(const std::string &code) { return code.substr(0, code.find_first_of("-_")); }

// The eight batch-3 families that take English only and send it as "en", the one spelling all eight accept
// (A§1.3, §2.3, §3.3, §5.3; B§1.3, §2.3, §3.3, §4.3). The other four never read a language.
bool english_only(const FamilyInfo &f) {
    for (const char *n : {"kitten_tts", "inflect_v2", "piper_tts", "soprano_tts", "tiny_voca", "gradium_phonon", "pocket_tts_small", "chatterbox_turbo"})
        if (is(f, n)) return true;
    return false;
}
bool is_sanotts(const FamilyInfo &f) { return f.engine_family == std::string_view("sanotts"); }
std::string clamped(float v, float lo, float hi) { return std::to_string(std::min(std::max(v, lo), hi)); }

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
    if (is(f, "kitten_tts")) return {"Leo", "Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki"};   // A§1.6
    if (is(f, "tiny_voca")) return {"M2", "F2"};                                                            // B§1.6
    if (is(f, "ming3_tts")) return {"US_Emma", "US_James", "UK_George", "UK_Charlotte"};   // ming3_tts.json:138-148
    if (is(f, "m5_tts_customvoice")) return {"1"};                                        // m5_tts.json:137-146
    if (is(f, "magpie_tts")) return {"Aria", "Jason", "John", "Leo", "Sofia"};             // magpie_tts.json:49-61
    if (is(f, "plapre")) return {"tor", "ida", "liv", "ask", "kaj"};                       // plapre.json:230-237
    if (is(f, "lfm2_audio_en")) return {"us_male", "us_female", "uk_male", "uk_female"};    // lfm2_audio.json:359-364
    if (is(f, "neutts")) return {"emily", "dave", "greta", "jo", "juliette", "mateo", "paul", "sophie", "steven"};   // neutts.json:34-50
    if (is(f, "kitten_tts2")) {
        // kitten_tts2.json's voice_id enum (= the 20261021 GGUF's voices.json), the default (Bruno) moved to the front.
        static const char *names[] = {
            "Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki", "Leo",
            "Matthew", "Elliot", "Willow", "Dolores", "Victor", "Dante", "Alfred", "Saoirse",
            "Claire", "Raven", "Marcus", "Herbert", "Diana", "Laurence", "Maeve", "Walter",
            "Edith", "Miles", "Grace", "Reginald", "Iris", "Frank", "Serena", "Julian",
            "Eleanor", "Otis", "Vincent", "Martha", "Sable", "Victoria", "PreparedBruno", "Arabic",
            "Chinese", "French", "German", "Hindi", "Italian", "Portuguese", "Russian", "Spanish",
            "AirportAnnouncer", "ArabicChildSchool", "ArabicFalconer", "ArabicMother", "ArabicNews", "AudiobookNarratorFemale", "BoredTeenager", "CalmHostageNegotiator",
            "ChineseKidSpringFestival", "ChineseLivestreamSeller", "ChineseNewsCctv", "ChineseXianxiaMaster", "DutchBaker", "DutchGrandpaStory", "DutchWeatherPresenter", "FairytaleNarratorWhimsical",
            "FrenchDocumentary", "FrenchGrandmereRecette", "FrenchTeacher", "FrenchWaiter", "GermanKidBirthday", "GermanKneipe", "GermanProfessor", "GermanTrainAnnouncement",
            "GrandmaBedtimeStory", "GriefEulogy", "HindiBollywoodDrama", "HindiCollegeFriends", "HindiDadiKahani", "HindiYogaTeacher", "IndonesianNewsAnchor", "IndonesianTourGuide",
            "ItalianChildSchool", "ItalianFashionDesigner", "ItalianFootballFan", "ItalianGondolier", "ItalianNonnaKitchen", "ItalianOperaTenor", "JapaneseAnimeHeroine", "JapaneseGrandma",
            "JapaneseSalarymanApology", "JapaneseTrainConductor", "KoreanGrandpaAdvice", "KoreanKdramaConfession", "KoreanNewsAnchor", "LittleGirlExplaining", "NervousFirstDate", "NewsAnchorFemale",
            "PilotCabinAnnouncement", "PolishBabciaPierogi", "PolishMountainGuide", "PolishNewsAnchor", "PolishPoetryStudent", "PortugueseBeach", "PortugueseBusiness", "PortugueseFado",
            "PortugueseGrandpaFarm", "PortugueseKidFutebol", "PortugueseNewsAnchor", "RussianBabushka", "RussianFairyTale", "RussianHockeyCheer", "RussianLiteratureTeacher", "RussianSpaceControl",
            "RussianTaxiDriver", "SarcasticCoworker", "SchoolboyPresentation", "SpanishAbuela", "SpanishBreakupSad", "SpanishChildCuento", "SpanishNews", "SpanishTango",
            "TurkishFisherman", "TurkishGrandmaCooking", "TurkishNewsAnchor", "WeatherPresenterCheerful"};
        std::vector<std::string> out{"Bruno"};
        for (const char *v : names)
            if (out.front() != v) out.emplace_back(v);
        return out;
    }
    if (is(f, "kokoro_tts")) {
        // kokoro_tts.json ui.builtin_voices, the default (ui.default_voice) moved to the front.
        static const char *ids[] = {
            "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river",
            "af_sarah", "af_sky", "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx",
            "am_puck", "am_santa", "bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george",
            "bm_lewis", "ef_dora", "em_alex", "em_santa", "ff_siwis", "hf_alpha", "hf_beta", "hm_omega", "hm_psi",
            "if_sara", "im_nicola", "jf_alpha", "jf_gongitsune", "jf_nezumi", "jf_tebukuro", "jm_kumo", "pf_dora",
            "pm_alex", "pm_santa", "zf_xiaobei", "zf_xiaoni", "zf_xiaoxiao", "zf_xiaoyi", "zm_yunjian", "zm_yunxi",
            "zm_yunxia", "zm_yunyang"};
        std::vector<std::string> out{"af_heart"};
        for (const char *v : ids)
            if (out.front() != v) out.emplace_back(v);
        return out;
    }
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

namespace {

namespace fs = std::filesystem;

// The rows whose session builds an EspeakPhonemizer from <engine_family>.espeak_data_path (batch3-facts-a, cross-family).
bool takes_espeak_option(const FamilyInfo &f) { return is(f, "kitten_tts") || is(f, "inflect_v2") || is(f, "piper_tts") || is_sanotts(f); }

// sanoTTS's voice languages (sanotts.json:14-29; A§4.3).
constexpr const char *kSanoLanguages[] = {"en", "vi", "id", "cs", "de", "es", "fr", "it", "pt", "ro", "ru", "tr", "ne", "hi"};

SessionPlan miotts_plan(const fs::path &model_file) {
    SessionPlan s;
    std::error_code dir_ec;
    const fs::path dir = fs::is_directory(model_file, dir_ec) ? model_file : model_file.parent_path();
    for (const fs::path &where : {dir, dir.parent_path() / "MioCodec-25Hz-44.1kHz-v2-GGUF"}) {
        std::vector<fs::path> found;
        std::error_code ec;
        for (fs::directory_iterator it(where, ec), end; !ec && it != end; it.increment(ec)) {
            const std::string name = it->path().filename().string();
            if (it->is_regular_file(ec) && name.rfind("miocodec-", 0) == 0 && it->path().extension() == ".gguf")
                found.push_back(it->path());
        }
        if (found.empty()) continue;
        std::sort(found.begin(), found.end());
        fs::path pick = found.front();
        for (const fs::path &p : found)
            if (p.filename().string().size() >= 10 && p.filename().string().rfind("-q8_0.gguf") == p.filename().string().size() - 10) pick = p;
        s.options["miotts.codec_model_path"] = pick.string();
        return s;
    }
    s.error = "miotts needs its MioCodec GGUF (miocodec-*.gguf) next to the model or in ../MioCodec-25Hz-44.1kHz-v2-GGUF";
    return s;
}

#if defined(_WIN32)
// `p` in the ANSI code page, exactly; "" when a character has no spelling there. WC_NO_BEST_FIT_CHARS keeps Windows from
// substituting a look-alike ("ü" → "u" in a code page without it), which would name another folder. A UTF-8 code page
// (a manifest's activeCodePage, or the system-wide setting) spells everything, and WideCharToMultiByte refuses
// WC_NO_BEST_FIT_CHARS for it, so that case is p.u8string().
std::string in_ansi_code_page(const fs::path &p) {
    if (GetACP() == CP_UTF8) return p.u8string();
    const std::wstring &w = p.native();
    if (w.empty()) return "";
    const int wn = static_cast<int>(w.size());
    BOOL used_default = FALSE;
    const int n = WideCharToMultiByte(CP_ACP, WC_NO_BEST_FIT_CHARS, w.data(), wn, nullptr, 0, nullptr, &used_default);
    if (n <= 0 || used_default) return "";
    std::string out(static_cast<size_t>(n), '\0');
    used_default = FALSE;
    if (WideCharToMultiByte(CP_ACP, WC_NO_BEST_FIT_CHARS, w.data(), wn, out.data(), n, nullptr, &used_default) != n || used_default)
        return "";
    return out;
}

// The spelling of `folder` that both of its readers get right, else "".
// 1. The family's session: std::filesystem::path(S) must be exactly `folder` (audio.cpp then checks it,
//    espeak_phonemizer.cpp:159-164).
// 2. eSpeak-ng: audio.cpp hands it the UTF-8 spelling of `folder`'s parent (espeak_phonemizer.cpp:105-107), which it opens
//    with the CRT's narrow stat (speech.c:247-259, common.c:43-48), decoded in the code page as std::filesystem decodes a
//    narrow string; so that UTF-8 spelling must read back as the parent. Outside a UTF-8 code page that means an ASCII
//    parent, or eSpeak would look in another folder and then fall back to ESPEAK_DATA_PATH, the registry or a system
//    install.
std::string read_back_by_both(const fs::path &folder) {
    try {
        const fs::path parent = folder.parent_path();
        if (fs::path(parent.u8string()).native() != parent.native()) return "";
        const std::string spelled = in_ansi_code_page(folder);
        if (!spelled.empty() && fs::path(spelled).native() == folder.native()) return spelled;
    } catch (const std::exception &) {
        // a byte sequence the code page cannot decode: no spelling
    }
    return "";
}

// `p`'s 8.3 short name, or `p` when it has none (short names off on that volume) or Windows cannot tell.
fs::path short_name(const fs::path &p) {
    const std::wstring &w = p.native();
    const DWORD need = GetShortPathNameW(w.c_str(), nullptr, 0);
    if (need == 0) return p;
    std::wstring out(need, L'\0');
    const DWORD got = GetShortPathNameW(w.c_str(), out.data(), need);
    if (got == 0 || got >= need) return p;
    out.resize(got);
    return fs::path(out);
}
#endif

}  // namespace

std::string narrow_spelling(const fs::path &p) {
#if defined(_WIN32)
    if (std::string s = read_back_by_both(p); !s.empty()) return s;
    // A parent folder eSpeak-ng cannot open by its UTF-8 name (C:\Users\Jürgen\... outside a UTF-8 code page) may still
    // have an ASCII 8.3 short name. Only the parent is shortened: audio.cpp refuses a data folder not named espeak-ng-data.
    const fs::path parent = short_name(p.parent_path());
    if (parent.native() == p.parent_path().native()) return "";
    return read_back_by_both(parent / p.filename());
#else
    return p.string();   // the bytes as they are: the family's path(std::string) takes them unchanged
#endif
}

SessionPlan plan_session(const FamilyInfo &f, const SessionInputs &in) {
    if (is(f, "miotts")) return miotts_plan(in.model_file);
    SessionPlan s;
    if (is_sanotts(f)) {
        const std::string own = lower(in.language);
        if (std::none_of(std::begin(kSanoLanguages), std::end(kSanoLanguages), [&](const char *l) { return own == l; })) {
            s.error = std::string(f.name) + " needs its voice's language in sk_tts_options.language";
            return s;
        }
    }
    if (takes_espeak_option(f)) {
        const fs::path data = in.lib_dir / "espeak-ng-data";
        std::error_code ec;
        if (!fs::is_regular_file(data / "phontab", ec)) {
            s.error = std::string(f.name) + " needs eSpeak-ng data: " + (data / "phontab").u8string() + " is missing";
            return s;
        }
        const std::string spelled = narrow_spelling(data);
        if (spelled.empty()) {
            s.error = std::string(f.name) + " cannot reach its eSpeak-ng data under " + in.lib_dir.u8string() +
                      ": Windows cannot spell that folder in this system's code page";
            return s;
        }
        s.options[std::string(f.engine_family) + ".espeak_data_path"] = spelled;
    }
    if (is(f, "sopro_tts")) s.options["sopro_tts.voice_cache_slots"] = "1";
    return s;
}

bool needs_espeak(const FamilyInfo &f) { return is(f, "kokoro_tts"); }

std::string ensure_espeak_data(const std::filesystem::path &lib_dir) {
    const char *set = std::getenv("AUDIOCPP_ESPEAK_DATA");
    if (set && *set) return "";   // the user's own choice stands
    const std::filesystem::path data = lib_dir / "espeak-ng-data";
    std::error_code ec;
    if (!std::filesystem::is_regular_file(data / "phontab", ec))
        return "kokoro_tts needs eSpeak-ng data: " + (data / "phontab").string() + " is missing";
    // audio.cpp reads it back with u8path(getenv(...)) (g2p_multilingual.cpp:88-93), so it gets the UTF-8 spelling;
    // path::string() would be the ANSI code page on Windows, which breaks a folder like C:\Users\Jürgen.
    const std::string value = data.u8string();
#if defined(_WIN32)
    _putenv_s("AUDIOCPP_ESPEAK_DATA", value.c_str());   // the CRT's getenv, which audio.cpp calls, sees it
#else
    setenv("AUDIOCPP_ESPEAK_DATA", value.c_str(), 1);
#endif
    return "";
}

std::string prepare_text(const FamilyInfo &f, std::string_view text) {
    std::string out(text);
    if (f.engine_family == std::string_view("vibevoice")) {
        // VibeVoice keeps only "Speaker N:" lines and drops every other line without a word (tokenizer_text.cpp:49-86;
        // A§6.6): the whole text becomes one speaker's line, whitespace and line breaks collapsed to single spaces.
        std::string flat;
        for (unsigned char c : out) {
            if (std::isspace(c)) { if (!flat.empty() && flat.back() != ' ') flat += ' '; }
            else flat += static_cast<char>(c);
        }
        if (!flat.empty() && flat.back() == ' ') flat.pop_back();
        return "Speaker 1: " + flat;
    }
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
    } else if (is(f, "chatterbox") || is(f, "magpie_tts")) {
        const bool chat = is(f, "chatterbox");
        const char *v = chat ? lookup(TABLE(kChatterbox), base_language(code)) : lookup(TABLE(kMagpie), base_language(code));
        if (!v) {
            p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + (chat ? spoken(TABLE(kChatterbox)) : spoken(TABLE(kMagpie)));
            return p;
        }
        p.text_language = v;
    } else if (is(f, "kokoro_tts")) {
        p.text_language.clear();   // the voice carries the language (below)
        bool known = false;
        for (const auto &k : kKokoro) known = known || base_language(code) == k.iso;
        if (!known) {
            p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks en, es, fr, hi, it, pt, zh";
            return p;
        }
    } else if (f.engine_family == std::string_view("dots_tts")) {
        // A plain-text "[EN]"-style tag; "auto" would ask for a Python language detector and throw (session.cpp:92-104).
        if (code == "auto" || code == "auto_detect") p.text_language.clear();
        else if (base_language(code) == "yue") p.text_language = "Cantonese";   // its tag for Cantonese (the README's example)
    } else if (is(f, "miotts") || f.engine_family == std::string_view("vibevoice") || is(f, "voxmel_tts") || is(f, "plapre") || is(f, "glm_tts") ||
               is(f, "neutts")) {
        const Pair *t = is(f, "miotts") ? kEnJa : is(f, "plapre") ? kDa : is(f, "glm_tts") ? kZhEn : is(f, "neutts") ? kEn : kEnZh;
        const size_t n = (is(f, "plapre") || is(f, "neutts")) ? 1 : 2;
        if (!lookup(t, n, base_language(code))) { p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + spoken(t, n); return p; }
    } else if (is(f, "kitten_tts2")) {
        if (!lookup(TABLE(kKitten), base_language(code))) {
            p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + spoken(TABLE(kKitten));
            return p;
        }
    } else if (english_only(f)) {
        if (base_language(code) != "en") { p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks en"; return p; }
        p.text_language = "en";
    } else if (is(f, "sopro_tts")) {
        const char *v = lookup(TABLE(kSopro), base_language(code));
        if (!v) { p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + spoken(TABLE(kSopro)); return p; }
        p.text_language = v;
    } else if (is_sanotts(f)) {
        // A voice speaks the one language it was loaded as and throws for any other spelling, "pt-BR" included (A§4.3).
        const std::string own = lower(in.load_language);
        if (own.empty() || base_language(code) != own) {
            p.error = std::string(f.name) + ": this voice speaks '" + own + "' only";
            return p;
        }
        p.text_language = own;
    } else if (f.engine_family == std::string_view("lfm2_audio")) {
        // Empty, "auto" or exactly the checkpoint's code; anything else throws (session.cpp:592-599; B§5.3).
        const char *own = is(f, "lfm2_audio_ja") ? "ja" : "en";
        if (code.empty() || code == "auto") p.text_language = "auto";
        else if (base_language(code) == own) p.text_language = own;
        else { p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + own; return p; }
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
        } else if (is(f, "lfm2_audio_ja")) {
            // The Japanese checkpoint has one voice and throws if any is named, "default" included (tts.cpp:104-107).
        } else if (is(f, "kitten_tts") || is(f, "tiny_voca")) {
            p.cached_voice_id = std::string(in.preset);   // their voices are names in the model (A§1.6, B§1.6)
        } else if (is(f, "gradium_phonon") || is(f, "pocket_tts_small") || is(f, "inflect_v2") || is(f, "piper_tts") ||
                   is_sanotts(f) || is(f, "soprano_tts") || is(f, "sopro_tts") || is(f, "chatterbox_turbo")) {
            // Dropped: gradium and pocket_tts_small would look for embeddings/<name>.safetensors and throw (B§2.6, §3.6);
            // the rest have one fixed voice or take only a clip.
        } else {
            p.cached_voice_id = std::string(in.preset);
        }
    }
    if (is(f, "kitten_tts2") && !p.send_clip && p.cached_voice_id.empty()) {
        // No chosen voice: the session's language picks one (a clip, when there is one, takes precedence in Kitten).
        p.cached_voice_id = lookup(TABLE(kKitten), base_language(code));
    }
    if (is(f, "kokoro_tts")) {
        // A preset of another language would make Kokoro read this text in that language, or throw: the session's
        // language wins and brings its own default voice (plan Review Focus 2).
        for (const auto &k : kKokoro)
            if (base_language(code) == k.iso) {
                const bool matches = !p.cached_voice_id.empty() && std::strchr(k.letters, p.cached_voice_id[0]) != nullptr;
                if (!matches) p.cached_voice_id = k.voice;
            }
    }
    if (f.voice_required && !p.send_clip) {
        p.error = std::string(f.name) + " cannot speak without a reference voice clip";
        return p;
    }

    // --- family quirks ---
    if (is(f, "supertonic") && in.speed != 1.0f) p.options["speaking_rate"] = std::to_string(in.speed);
    if (is(f, "kokoro_tts") && in.speed != 1.0f) p.options["speed"] = std::to_string(in.speed);
    // batch 3: `speed` only where a family declares it, and clamped to its range (kitten_tts has none: any positive value, A§1.7;
    // inflect_v2 A§2.7, piper_tts A§3.7 and sanotts A§4.7 0.5-2.0; tiny_voca 0.25-4.0, B§1.7). soprano, sopro, gradium, pocket_tts_small
    // and chatterbox_turbo never get it: three are strict and would throw.
    if (in.speed != 1.0f) {
        if (is(f, "kitten_tts")) p.options["speed"] = std::to_string(in.speed);
        else if (is(f, "inflect_v2") || is(f, "piper_tts") || is_sanotts(f)) p.options["speed"] = clamped(in.speed, 0.5f, 2.0f);
        else if (is(f, "tiny_voca")) p.options["speed"] = clamped(in.speed, 0.25f, 4.0f);
    }
    // MeanFlow is a few-step checkpoint (its card: NFE = 4); the spec's default of 10 applies to every checkpoint (A§5.1).
    if (is(f, "dots_tts_mf")) p.options["num_inference_steps"] = "4";
    // VoxCPM2's streaming path rejects its own retry default (voxcpm2/generator.cpp).
    if (is(f, "voxcpm2") && in.streaming_session) p.options["retry_badcase"] = "false";

    // Ruling R7(s4), revised 2026-11-29: a fixed seed makes every family repeatable, sampled or not, so no family is
    // forced to greedy decoding any more. Greedy made Qwen3-TTS run on past its text (the official audio.cpp CLI:
    // 141 characters, 9.9 s sampled, 19.8 s greedy), and qwen3_tts, index_tts2, chatterbox and miotts all sample by
    // default. moss_tts_nano still asks for sampling explicitly (Ruling R23), the value its spec defaults to anyway.
    if (f.accepts_do_sample && f.sample_decode) p.options["do_sample"] = "true";
    // The fixed seed is 0, except where a family reads 0 as "pick a random seed": Chatterbox's T3 and S3Gen
    // (choose_seed, audio.cpp framework/codecs/s3gen_runtime.cpp:2377 and models/chatterbox/component_weights.cpp).
    // kitten_tts2 decodes with S3Gen too, and so does Chatterbox Turbo (B§4.8).
    p.options["seed"] = (is(f, "chatterbox") || is(f, "kitten_tts2") || is(f, "chatterbox_turbo")) ? "1" : "0";
    return p;
}

}  // namespace sk::tts
