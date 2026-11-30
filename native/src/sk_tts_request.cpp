#include "sk_tts_request.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <thread>
#include <utility>

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef NOMINMAX
#    define NOMINMAX
#  endif
#  include <windows.h>
#  include <objbase.h>   // CoTaskMemFree
#  include <shlobj.h>    // SHGetKnownFolderPath, FOLDERID_ProgramData
#  if defined(_MSC_VER)
#    pragma comment(lib, "shell32.lib")   // SHGetKnownFolderPath
#    pragma comment(lib, "ole32.lib")     // CoTaskMemFree
#    pragma comment(lib, "uuid.lib")      // FOLDERID_ProgramData
#  endif
#else
#  include <unistd.h>    // getpid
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

#define TABLE(t) t, sizeof(t) / sizeof((t)[0])

// The language part of a code: "pt-BR" → "pt".
std::string base_language(const std::string &code) { return code.substr(0, code.find_first_of("-_")); }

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

SessionPlan plan_session(const FamilyInfo &f, const std::filesystem::path &model_file) {
    SessionPlan s;
    if (!is(f, "miotts")) return s;
    namespace fs = std::filesystem;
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

bool needs_espeak(const FamilyInfo &f) { return is(f, "kokoro_tts"); }

namespace {
namespace fs = std::filesystem;

#if defined(_WIN32)
// eSpeak-ng opens the espeak-ng-data folder `data` when the UTF-8 spelling of its parent, which audio.cpp hands it
// (espeak_phonemizer.cpp:105-107), reads back as that parent in the code page the CRT's narrow stat decodes it in
// (speech.c:247-259, common.c:43-48). std::filesystem::path(std::string) decodes in that same code page (the CRT
// locale's when it is UTF-8, else the ANSI one), so it stands in for the stat: in practice an ASCII parent, or a UTF-8
// code page (a manifest's activeCodePage, or the system-wide setting).
bool utf8_parent_reads_back(const fs::path &data) {
    try {
        std::error_code ec;
        const fs::path parent = fs::absolute(data, ec).lexically_normal().parent_path();   // as audio.cpp makes it
        return !ec && fs::path(parent.u8string()).native() == parent.native();
    } catch (const std::exception &) {
        return false;   // bytes the code page cannot decode
    }
}

// `dir`'s 8.3 short name, or `dir` when it has none (short names off on that volume) or Windows cannot tell.
fs::path short_name(const fs::path &dir) {
    const std::wstring &w = dir.native();
    const DWORD need = GetShortPathNameW(w.c_str(), nullptr, 0);
    if (need == 0) return dir;
    std::wstring out(need, L'\0');
    const DWORD got = GetShortPathNameW(w.c_str(), out.data(), need);
    if (got == 0 || got >= need) return dir;
    out.resize(got);
    return fs::path(out);
}

// %ProgramData% (FOLDERID_ProgramData; its environment variable if the shell cannot say), or empty.
fs::path program_data() {
    fs::path out;
    PWSTR known = nullptr;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_ProgramData, KF_FLAG_DEFAULT, nullptr, &known)) && known) out = fs::path(known);
    CoTaskMemFree(known);
    if (out.empty()) {
        wchar_t buf[MAX_PATH];
        const DWORD n = GetEnvironmentVariableW(L"ProgramData", buf, MAX_PATH);
        if (n > 0 && n < MAX_PATH) out = fs::path(std::wstring(buf, n));
    }
    return out;
}
#endif

std::string unreachable(std::string_view family, const fs::path &lib_dir) {
    return std::string(family) + " cannot reach its eSpeak-ng data under " + lib_dir.u8string() +
           ": eSpeak-ng opens folders in this system's code page and Windows offers no ASCII spelling for it";
}

// An error's text for a UTF-8 message. Windows words its own in the ANSI code page, so then only its number.
std::string reason(const std::error_code &ec) {
    const std::string text = ec.message();
    for (unsigned char c : text)
        if (c >= 0x80) return "error " + std::to_string(ec.value());
    return text;
}

// FNV-1a, 64 bits. No security claim: it only gives different data a different folder name.
struct Fnv1a {
    uint64_t h = 1469598103934665603ull;
    void add(const void *p, size_t n) {
        const unsigned char *b = static_cast<const unsigned char *>(p);
        for (size_t i = 0; i < n; ++i) {
            h ^= b[i];
            h *= 1099511628211ull;
        }
    }
};

// The stamp of an espeak-ng-data folder: every file's path relative to it, its bytes and size, in path order, so the same
// data has the same stamp wherever it is installed. "" when the folder is missing or a file cannot be read.
std::string content_stamp(const fs::path &data) {
    std::vector<std::pair<std::string, fs::path>> files;
    std::error_code ec;
    for (fs::recursive_directory_iterator it(data, ec), end; !ec && it != end; it.increment(ec)) {
        std::error_code type;
        const bool file = it->is_regular_file(type);
        if (type) return "";
        if (file) files.emplace_back(it->path().lexically_relative(data).generic_u8string(), it->path());
    }
    if (ec || files.empty()) return "";
    std::sort(files.begin(), files.end());
    Fnv1a f;
    std::vector<char> buf(1 << 16);
    for (const auto &[rel, path] : files) {
        f.add(rel.c_str(), rel.size() + 1);   // with its NUL, so a name never runs into the bytes
        std::ifstream in(path, std::ios::binary);
        if (!in) return "";
        uint64_t size = 0;
        while (in.read(buf.data(), static_cast<std::streamsize>(buf.size())) || in.gcount() > 0) {
            f.add(buf.data(), static_cast<size_t>(in.gcount()));
            size += static_cast<uint64_t>(in.gcount());
        }
        if (in.bad()) return "";
        f.add(&size, sizeof size);
    }
    char hex[17];
    std::snprintf(hex, sizeof hex, "%016llx", static_cast<unsigned long long>(f.h));
    return hex;
}

// A name no other process or thread is using at the same time: this process's id and a counter.
std::string unique_suffix() {
    static std::atomic<unsigned> counter{0};
#if defined(_WIN32)
    const unsigned long pid = GetCurrentProcessId();
#else
    const unsigned long pid = static_cast<unsigned long>(getpid());
#endif
    return std::to_string(pid) + "-" + std::to_string(counter.fetch_add(1));
}

// Renames the folder `from` to `to`; never replaces an existing `to` that holds anything (Windows: MoveFileExW without
// MOVEFILE_REPLACE_EXISTING; POSIX: rename(2) replaces only an empty folder, which a copy never is).
bool rename_folder(const fs::path &from, const fs::path &to) {
#if defined(_WIN32)
    return MoveFileExW(from.c_str(), to.c_str(), 0) != 0;
#else
    std::error_code ec;
    fs::rename(from, to, ec);
    return !ec;
#endif
}

// Removes a folder this load made. Windows refuses while a virus scanner still reads a fresh file, so a few tries.
void remove_folder(const fs::path &dir) {
    for (int attempt = 0; attempt < 20; ++attempt) {
        std::error_code ec;
        fs::remove_all(dir, ec);
        if (!ec && !fs::exists(dir, ec)) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
}

// The Copy way (sk_tts_request.h): <copy_root>/espeak-<stamp>/espeak-ng-data. Each load that needs a copy makes its own in
// a temporary sibling and checks it, then renames it into place; a load that loses the race finds the winner's copy whole
// and uses it. "Whole" means its files hash to the stamp, so a damaged copy is replaced, never used.
EspeakReach copy_espeak_data(std::string_view family, const fs::path &lib_dir, const fs::path &data, const EspeakPlatform &p) {
    const auto refuse = [&](const std::string &why) {
        EspeakReach no;
        no.error = unreachable(family, lib_dir) + why;
        return no;
    };
    const std::string stamp = content_stamp(data);
    if (stamp.empty()) return refuse(", and the files under " + data.u8string() + " cannot be read to copy them");
    const fs::path dir = p.copy_root / ("espeak-" + stamp);
    const fs::path target = dir / "espeak-ng-data";
    if (!p.opens(target)) return refuse("");   // %ProgramData% itself outside what the code page spells
    const auto failed = [&](const std::string &why) {
        return refuse(", and copying the data to " + p.copy_root.u8string() + " failed: " + why);
    };
    const auto whole = [&] { return content_stamp(target) == stamp; };
    EspeakReach r;
    r.folder = target;
    r.way = EspeakWay::Copy;
    if (whole()) return r;

    std::error_code ec;
    fs::create_directories(p.copy_root, ec);
    if (ec) return failed(reason(ec));
    const fs::path tmp = p.copy_root / ("espeak-" + stamp + ".tmp-" + unique_suffix());
    fs::remove_all(tmp, ec);   // a folder of this very name is a crashed run's leftover: no running process has this id
    fs::create_directory(tmp, ec);
    if (!ec) fs::copy(data, tmp / "espeak-ng-data", fs::copy_options::recursive, ec);
    if (ec || content_stamp(tmp / "espeak-ng-data") != stamp) {
        remove_folder(tmp);
        return failed(ec ? reason(ec) : "the copy in " + tmp.u8string() + " does not match the data");
    }
    // A virus scanner can still hold a file of the fresh copy, which makes Windows refuse the rename for a moment: retried.
    for (int attempt = 0; attempt < 40; ++attempt) {
        if (rename_folder(tmp, dir)) return r;
        if (whole()) {   // another load's copy is in place
            remove_folder(tmp);
            return r;
        }
        std::error_code ignored;
        if (fs::exists(dir, ignored)) fs::remove_all(dir, ignored);   // a damaged copy: replaced on the next attempt
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    remove_folder(tmp);
    return failed("cannot rename " + tmp.u8string() + " to " + dir.u8string());
}
}  // namespace

EspeakPlatform this_platform() {
    EspeakPlatform p;
#if defined(_WIN32)
    p.opens = utf8_parent_reads_back;
    p.short_name = short_name;
    if (const fs::path root = program_data(); !root.empty()) p.copy_root = root / "Sokuji";
#else
    p.opens = [](const std::filesystem::path &) { return true; };   // the stat takes the UTF-8 bytes as they are
    p.short_name = [](const std::filesystem::path &dir) { return dir; };
#endif
    return p;
}

const char *describe(EspeakWay way) {
    switch (way) {
    case EspeakWay::UserSetting: return "the user's AUDIOCPP_ESPEAK_DATA";
    case EspeakWay::BesideLibrary: return "beside the library";
    case EspeakWay::ShortName: return "the library folder's 8.3 short name";
    case EspeakWay::Copy: return "a copy, as the library folder has no spelling eSpeak-ng opens";
    }
    return "";
}

EspeakReach reach_espeak_data(std::string_view family, const std::filesystem::path &lib_dir, const EspeakPlatform &p) {
    namespace fs = std::filesystem;
    EspeakReach r;
    const fs::path data = lib_dir / "espeak-ng-data";
    std::error_code ec;
    if (!fs::is_regular_file(data / "phontab", ec)) {
        r.error = std::string(family) + " needs eSpeak-ng data: " + (data / "phontab").u8string() + " is missing";
        return r;
    }
    if (p.opens(data)) {
        r.folder = data;
        return r;
    }
    // Only lib_dir is shortened: audio.cpp refuses a data folder not named espeak-ng-data.
    const fs::path shortened = p.short_name(lib_dir) / "espeak-ng-data";
    if (shortened != data && fs::is_regular_file(shortened / "phontab", ec) && p.opens(shortened)) {
        r.folder = shortened;
        r.way = EspeakWay::ShortName;
        return r;
    }
    if (!p.copy_root.empty()) return copy_espeak_data(family, lib_dir, data, p);
    r.error = unreachable(family, lib_dir);
    return r;
}

EspeakReach ensure_espeak_data(const std::filesystem::path &lib_dir, const EspeakPlatform &platform) {
    EspeakReach r;
    const char *set = std::getenv("AUDIOCPP_ESPEAK_DATA");
    if (set && *set) {   // the user's own choice stands
        r.way = EspeakWay::UserSetting;
        return r;
    }
    r = reach_espeak_data("kokoro_tts", lib_dir, platform);
    if (!r.error.empty()) return r;
    // audio.cpp reads it back with u8path(getenv(...)) (g2p_multilingual.cpp:88-93), so it gets the UTF-8 spelling;
    // path::string() would be the ANSI code page on Windows.
    const std::string value = r.folder.u8string();
#if defined(_WIN32)
    _putenv_s("AUDIOCPP_ESPEAK_DATA", value.c_str());   // the CRT's getenv, which audio.cpp calls, sees it
#else
    setenv("AUDIOCPP_ESPEAK_DATA", value.c_str(), 1);
#endif
    return r;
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
    p.options["seed"] = (is(f, "chatterbox") || is(f, "kitten_tts2")) ? "1" : "0";   // kitten_tts2 decodes with S3Gen too
    return p;
}

}  // namespace sk::tts
