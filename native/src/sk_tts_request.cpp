#include "sk_tts_request.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <climits>   // PATH_MAX
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <mutex>
#include <random>
#include <thread>
#include <utility>

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef NOMINMAX
#    define NOMINMAX   // clamped() below calls std::min / std::max
#  endif
#  include <windows.h>
#  include <aclapi.h>    // GetSecurityInfo
#  include <objbase.h>   // CoTaskMemFree
#  include <sddl.h>      // SID and security-descriptor strings
#  include <shlobj.h>    // SHGetKnownFolderPath, FOLDERID_ProgramData
#  if defined(_MSC_VER)
#    pragma comment(lib, "advapi32.lib")  // the security calls
#    pragma comment(lib, "shell32.lib")   // SHGetKnownFolderPath
#    pragma comment(lib, "ole32.lib")     // CoTaskMemFree
#    pragma comment(lib, "uuid.lib")      // FOLDERID_ProgramData
#  endif
#else
#  include <unistd.h>    // getpid
#endif

// The N_PATH_HOME the static eSpeak-ng is built with (native/cmake/upstreams.cmake, SOKUJI_ESPEAK_PATH_HOME), which every
// target that compiles this file gets from native/CMakeLists.txt.
#ifndef SK_ESPEAK_PATH_HOME
#  error "SK_ESPEAK_PATH_HOME is not defined: the size of the static eSpeak-ng's path buffer (native/cmake/upstreams.cmake)"
#endif
static_assert(SK_ESPEAK_PATH_HOME > 230, "eSpeak-ng's path buffer must outgrow its own sizes (160 POSIX, 230 Windows)");

namespace sk::tts {
namespace {

// The nine families shipped before batch 1 keep their other flags (the history of each value is in the comment
// block above this table's old home, git show 0e1509e58:native/src/sk_tts.cpp, lines 68-125): transcript_required =
// omnivoice, qwen3_tts; sample_decode = moss_tts_nano (Ruling R23); irodori_tts is the one strict-options family.
// The batch-1 rows come from work/native-ggml1/batch1-facts.md, "Fills" of each family's section.
// strm (streaming design §5.2): true for every family whose model_specs/<family>.json lists the streaming mode, so its
// session is a streaming one and sk_tts delivers each chunk (push sink or pull, sk_tts.cpp synth_streaming), except
// omnivoice, whose streaming path delivers the raw audio and skips its own trim, loudness scaling and fade, and makes
// one chunk per sentence anyway. sk_tts_options.mode 1 still opens any family offline.
constexpr FamilyInfo kFamilies[] = {
    // name                    engine_family   task               strm   clones transcr rate   sample do_smp ref_txt voice_req
    {"moss_tts_nano",        "moss_tts_nano", Task::Tts,          true,  true,  false,  48000, true,  true,  true,  false},
    {"qwen3_tts",            "qwen3_tts",     Task::Tts,          true,  true,  true,   24000, false, true,  true,  false},
    {"omnivoice",            "omnivoice",     Task::Tts,          false, true,  true,   24000, false, true,  true,  false},
    {"pocket_tts",           "pocket_tts",    Task::Tts,          true,  true,  false,  24000, false, true,  true,  false},
    {"supertonic",           "supertonic",    Task::Tts,          true,  false, false,  44100, false, true,  true,  false},
    {"voxcpm1",              "voxcpm1",       Task::Tts,          true,  true,  false,  16000, false, true,  true,  false},
    {"voxcpm2",              "voxcpm2",       Task::Tts,          true,  true,  false,  48000, false, true,  true,  false},
    {"irodori_tts",          "irodori_tts",   Task::Tts,          true,  true,  false,  48000, false, false, false, false},
    {"index_tts2",           "index_tts2",    Task::Tts,          true,  true,  false,  22050, false, true,  true,  false},
    // batch 1 (facts §1-§7)
    {"ming3_tts",            "ming3_tts",     Task::Tts,          true,  true,  false,  44100, false, false, true,  false},
    {"m5_tts_voiceclone",    "m5_tts",        Task::Tts,          true,  true,  true,   24000, false, false, true,  true},
    {"m5_tts_customvoice",   "m5_tts",        Task::Tts,          true,  false, false,  24000, false, false, false, false},
    {"cosyvoice3",           "cosyvoice3",    Task::Tts,          false, true,  false,  24000, false, false, true,  true},
    {"zonos3",               "zonos3",        Task::Tts,          true,  true,  false,  44100, false, false, false, false},
    {"audio8_tts",           "audio8_tts",    Task::Tts,          true,  true,  true,   44100, false, false, true,  false},
    {"fireredtts3_base",     "fireredtts3",   Task::VoiceCloning, false, true,  false,  24000, false, false, true,  true},
    {"fireredtts3_instruct", "fireredtts3",   Task::Tts,          false, true,  false,  24000, false, false, true,  true},
    {"lfm3_audio",           "lfm3_audio",    Task::Tts,          true,  false, false,  24000, false, false, false, false},
    // batch 2 (work/native-ggml1/batch2-facts.md, "Fills" of A§1-§6 and B§1, §3, §5).
    {"chatterbox",           "chatterbox",    Task::Tts,          false, true,  false,  24000, false, true,  false, true},
    {"magpie_tts",           "magpie_tts",    Task::Tts,          false, false, false,  22050, false, false, false, false},
    {"kokoro_tts",           "kokoro_tts",    Task::Tts,          true,  false, false,  24000, false, false, false, false},
    {"miotts",               "miotts",        Task::Tts,          false, true,  false,  44100, false, true,  false, true},
    // dots.tts: bare synthesis is "random-voice sampling, only meaningful on a fine-tuned single-speaker checkpoint"
    // (studio-dots-ai/dots.tts README), so a clip is required.
    // SOAR with a clip and its transcript fails from a session's second utterance on ("Cannot allocate
    // dots_tts.flow.prefix persistent tensors": its DiT prefix cache, flow_soar.cpp:79-108; Vulkan on GB10 and an
    // RTX 4070), so it clones from the clip alone and never gets the transcript. MeanFlow takes it.
    {"dots_tts_soar",        "dots_tts",      Task::Tts,          true,  true,  false,  48000, false, false, false, true},
    {"dots_tts_mf",          "dots_tts",      Task::Tts,          true,  true,  false,  48000, false, false, true,  true},
    {"vibevoice",            "vibevoice",     Task::Tts,          true,  true,  false,  24000, false, true,  false, false},
    // The 7B checkpoint under its own name, so the catalog can keep it off the CPU (owner, card f2231f4c).
    {"vibevoice_7b",         "vibevoice",     Task::Tts,          true,  true,  false,  24000, false, true,  false, false},
    {"voxmel_tts",           "voxmel_tts",    Task::Tts,          false, true,  true,   24000, false, false, true,  false},
    {"plapre",               "plapre",        Task::Tts,          true,  true,  false,  24000, false, false, true,  false},
    {"lfm2_audio_en",        "lfm2_audio",    Task::Tts,          true,  false, false,  24000, false, false, false, false},
    {"lfm2_audio_ja",        "lfm2_audio",    Task::Tts,          true,  false, false,  24000, false, false, false, false},
    // batch 2, kept by the owner (card 71b1aa15; B§2, §4, §6): glm_tts needs a clip and its transcript, kitten_tts2 a
    // transcript with a clip; neutts never clones.
    {"glm_tts",              "glm_tts",       Task::Tts,          false, true,  true,   24000, false, false, true,  true},
    {"kitten_tts2",          "kitten_tts2",   Task::Tts,          false, true,  true,   24000, false, false, true,  false},
    {"neutts",               "neutts",        Task::Tts,          true,  false, false,  24000, false, false, false, false},
    // batch 3 (work/native-ggml1/batch3-facts-a.md A§1-§6 and batch3-facts-b.md B§1-§4, "Fills"). None samples or takes
    // reference_text. sanoTTS has two names, one per graph, so caps.sample_rate is exact: the nano voices speak at 24 kHz, the
    // piperlite ones at 22.05 kHz (A§4.1); tiers and the op recording key on engine_family `sanotts`. Four stream (pull
    // events): soprano_tts one text chunk at a time through the offline path's own synthesize(); sopro_tts about 0.68 s at a
    // time, with the gain, lead gate, trail trim, fades and limiter its offline path applies; gradium_phonon (the pocket_tts
    // session) and pocket_tts_small an 80 ms frame each, pocket_tts_small with its decoder fade-in per text chunk as offline.
    // The other six are offline-only in audio.cpp.
    {"kitten_tts",           "kitten_tts",    Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"inflect_v2",           "inflect_v2",    Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"piper_tts",            "piper_tts",     Task::Tts,          false, false, false,  22050, false, false, false, false},
    {"sanotts_nano",         "sanotts",       Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"sanotts_piperlite",    "sanotts",       Task::Tts,          false, false, false,  22050, false, false, false, false},
    {"soprano_tts",          "soprano_tts",   Task::Tts,          true,  false, false,  32000, false, false, false, false},
    {"sopro_tts",            "sopro_tts",     Task::Tts,          true,  true,  false,  24000, false, false, false, true},
    {"tiny_voca",            "tiny_voca",     Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"gradium_phonon",       "gradium_phonon", Task::Tts,         true,  false, false,  24000, false, false, false, false},
    {"pocket_tts_small",     "pocket_tts_small", Task::Tts,       true,  true,  false,  24000, false, false, false, false},
    {"chatterbox_turbo",     "chatterbox_turbo", Task::Tts,       false, false, false,  24000, false, false, false, false},
    // batch 4 (work/native-ggml1/batch4-facts.md, "Fills" of B4§2, §3, §4, §6 and §10; plan 2026-12-02-tts-batch4.md Task 1;
    // vieneu_v3_turbo deferred, kizuna-ai-lab/sokuji#911). None samples. Four stream (push: breeze_tts, fish_audio,
    // voxtral_tts; pull: zipvoice, one whole text chunk per event); outetts is offline-only. Breeze, Fish and OuteTTS speak a
    // new random voice on every request without a clip, a different voice every sentence in Sokuji, so like dots.tts they
    // need a clip and its transcript (voice_required, the plan's voice model ruling); ZipVoice needs both by itself
    // (B4§10.3). voxtral_tts speaks its 20 presets and throws on a clip (B4§6.3). fish_audio speaks at its codec's default
    // 44.1 kHz (B4§4.1).
    {"outetts",              "outetts",       Task::Tts,          false, true,  true,   24000, false, false, true,  true},
    {"voxtral_tts",          "voxtral_tts",   Task::Tts,          true,  false, false,  24000, false, false, false, false},
    {"zipvoice",             "zipvoice",      Task::Tts,          true,  true,  true,   24000, false, false, true,  true},
    {"breeze_tts",           "breeze_tts",    Task::Tts,          true,  true,  true,   24000, false, false, true,  true},
    {"fish_audio",           "fish_audio",    Task::Tts,          true,  true,  true,   44100, false, false, true,  true},
    // batch 5 (audio.cpp 0.9.9, 2026-12). None samples. qwen3_tts_custom is Qwen3-TTS's CustomVoice checkpoint: nine named
    // speakers, no cloning. kitten_tts_mini2 (Kitten TTS 2 Mini) and gradium_phonon_40m load as the families of their older
    // siblings but speak other languages than English, so they have names of their own. longcat_audiodit2 speaks a new
    // random voice on every request without a clip, so like dots.tts it needs one, and its transcript.
    {"qwen3_tts_custom",     "qwen3_tts",     Task::Tts,          true,  false, false,  24000, false, true,  false, false},
    {"irodori_tts_v5",       "irodori_tts_v5", Task::Tts,         true,  true,  false,  48000, false, false, false, false},
    {"libra_tts",            "libra_tts",     Task::Tts,          true,  false, false,  24000, false, false, false, false},
    {"kitten_tts_mini2",     "kitten_tts",    Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"kale_tts",             "kale_tts",      Task::Tts,          false, false, false,  24000, false, false, false, false},
    {"chotu_tts",            "chotu_tts",     Task::Tts,          true,  false, false,  24000, false, false, false, false},
    {"gigaedge_tts",         "gigaedge_tts",  Task::Tts,          true,  false, false,  24000, false, false, false, false},
    {"gradium_phonon_40m",   "gradium_phonon", Task::Tts,         true,  false, false,  24000, false, false, false, false},
    {"reverb",               "reverb",        Task::Tts,          false, true,  true,   24000, false, false, true,  false},
    {"longcat_audiodit2",    "longcat_audiodit2", Task::Tts,      false, true,  true,   24000, false, false, true,  true},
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

// qwen3_tts: text_language. audio.cpp v0.9.6's talker maps exactly these ISO codes to the full names its GGUF keys its
// language table by (qwen3_tts/talker.cpp:558-574) and throws for any other name but "auto".
constexpr Pair kQwen3[] = {{"zh", "zh"}, {"en", "en"}, {"ja", "ja"}, {"ko", "ko"}, {"de", "de"},
                           {"fr", "fr"}, {"ru", "ru"}, {"pt", "pt"}, {"es", "es"}, {"it", "it"}};

// batch 4: the languages each family speaks, on base codes. A code outside its set is refused: none of the five reads the
// target language for itself (B4 cross-family, "Planner and catalog gaps" point 1).
// outetts: the spec's 23 (B4§2.1).
constexpr const char *kOuteTts[] = {"ar", "be", "bn", "de", "en", "es", "fa", "fr", "hu", "it", "ja", "ka",
                                    "ko", "lt", "lv", "nl", "pl", "pt", "ru", "sw", "ta", "uk", "zh"};
// fish_audio: the spec says only "80+ languages" (B4§4.1); these are the 83 of fishaudio/s2-pro's `language:` front matter
// at 1de9996b, written as the app's codes (Intl.getCanonicalLocales: jw -> jv, tl -> fil).
constexpr const char *kFish[] = {
    "zh", "en", "ja", "ko", "es", "pt", "ar", "ru", "fr", "de", "sv", "it", "tr", "no", "nl", "cy", "eu", "ca", "da", "gl", "ta",
    "hu", "fi", "pl", "et", "hi", "la", "ur", "th", "vi", "jv", "bn", "yo", "sl", "cs", "sw", "nn", "he", "ms", "uk", "id", "kk",
    "bg", "lv", "my", "fil", "sk", "ne", "fa", "af", "el", "bo", "hr", "ro", "sn", "mi", "yi", "am", "be", "km", "is", "az", "sd",
    "br", "sq", "ps", "mn", "ht", "ml", "sr", "sa", "te", "ka", "bs", "pa", "lt", "kn", "si", "hy", "mr", "as", "gu", "fo"};
// voxtral_tts: the spec's nine (B4§6.1), each with the voice it speaks when the user has chosen none. The voice carries no
// language, but upstream pairs the language-named presets with those languages; English has the five general ones only
// (B4§6.3). The male one of each, as the default casual_male is (plan Task 1 ruling; cost if wrong: this table).
constexpr Pair kVoxtral[] = {{"en", "casual_male"}, {"fr", "fr_male"}, {"es", "es_male"}, {"de", "de_male"}, {"it", "it_male"},
                             {"pt", "pt_male"},     {"nl", "nl_male"}, {"ar", "ar_male"}, {"hi", "hi_male"}};

// batch 5. libra_tts: the `language` option, these 16 or it throws (libra_tts/session.cpp); unset it guesses from the text.
constexpr const char *kLibra[] = {"en", "zh", "ja", "ko", "de", "fr", "es", "it", "pt", "ru", "ar", "hi", "pa", "bn", "ur", "id"};
// gradium_phonon_40m: it reads no language. What all its checkpoints speak: the multilingual one en, fr, de, es and pt, each
// other one a single language (the app loads those with theirs).
constexpr const char *kPhonon40m[] = {"en", "fr", "de", "es", "pt", "ar", "nl", "fi", "hi", "it", "ja", "ko", "no", "pl", "sv"};
constexpr const char *kPhonon40mMultilingual[] = {"en", "fr", "de", "es", "pt"};
constexpr Pair kRu[] = {{"ru", "ru"}};
// kitten_tts_mini2: every voice belongs to one language ("en.diana") and throws for another. The voice each language speaks
// when the user has chosen none is the model's own (default_voices in its config). Japanese is left out: it takes phonemes only.
constexpr Pair kKittenMini2[] = {
    {"en", "en.eleanor"}, {"de", "de.lena"},   {"es", "es.lucia"},   {"it", "it.giulia"},  {"pt", "pt.beatriz"},
    {"ru", "ru.anastasia"}, {"hi", "hi.priya"}, {"fr", "fr.camille"}, {"da", "da.freja"},   {"fi", "fi.aino"},
    {"ko", "ko.seoyeon"}, {"nl", "nl.sanne"},  {"sv", "sv.astrid"},  {"sw", "sw.zawadi"},  {"tr", "tr.elif"}};
// reverb: likewise the voice each language speaks; the voices are named by language ("de_female_standard").
constexpr Pair kReverb[] = {{"en", "en_female_narrator"}, {"de", "de_female_standard"}, {"fr", "fr_female_standard"},
                            {"es", "es_male_standard_1"}, {"it", "it_male_standard"},   {"pl", "pl_male_standard"},
                            {"pt", "pt_female_standard"}};

#define TABLE(t) t, sizeof(t) / sizeof((t)[0])

bool listed(const char *const *list, size_t n, const std::string &code) {
    return std::any_of(list, list + n, [&](const char *l) { return code == l; });
}

std::string spoken(const char *const *list, size_t n) {
    std::string out;
    for (size_t i = 0; i < n; ++i) { if (!out.empty()) out += ", "; out += list[i]; }
    return out;
}

// The language part of a code: "pt-BR" → "pt".
std::string base_language(const std::string &code) { return code.substr(0, code.find_first_of("-_")); }

// The eight batch-3 families (and batch 5's kale_tts and chotu_tts) that take English only and send it as "en", the one spelling all eight accept
// (A§1.3, §2.3, §3.3, §5.3; B§1.3, §2.3, §3.3, §4.3). The other four never read a language.
bool english_only(const FamilyInfo &f) {
    for (const char *n : {"kitten_tts", "inflect_v2", "piper_tts", "soprano_tts", "tiny_voca", "gradium_phonon", "pocket_tts_small", "chatterbox_turbo", "kale_tts", "chotu_tts"})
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

ModeChoice choose_mode(const FamilyInfo &f, int32_t mode) {
    ModeChoice c;
    switch (mode) {
    case 0: c.streaming = f.streaming; break;
    case 1: c.streaming = false; break;
    case 2:
        if (!f.streaming) c.error = std::string(f.name) + " has no streaming mode";
        else c.streaming = true;
        break;
    default:
        c.error = "mode must be 0 (the family's default), 1 (offline) or 2 (streaming), got " + std::to_string(mode);
    }
    return c;
}

std::string valid_family_names() {
    std::string out;
    for (const auto &f : kFamilies) { if (!out.empty()) out += " | "; out += f.name; }
    return out;
}

std::vector<std::string> static_presets(const FamilyInfo &f) {
    if (is(f, "kitten_tts")) return {"Leo", "Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki"};   // A§1.6
    if (is(f, "qwen3_tts_custom")) return {"vivian", "serena", "uncle_fu", "dylan", "eric", "ryan", "aiden", "ono_anna", "sohee"};   // qwen3_tts.json, voice_id
    if (is(f, "libra_tts")) return {"nina", "sofia", "aliya", "omar", "jon", "bob", "maya", "sam"};
    if (is(f, "kale_tts")) return {"kenzie", "simone", "amy", "frankie", "darlene", "owen", "toby", "jack", "earl", "magnus"};
    if (is(f, "chotu_tts")) return {"af_heart", "af_bella", "af_nicole", "am_adam", "am_fenrir", "am_michael", "bf_emma", "bm_lewis"};
    if (is(f, "gigaedge_tts")) return {"voice_1", "voice_2"};
    if (is(f, "reverb"))   // reverb.json ui.builtin_voices, the default moved to the front
        return {"en_female_narrator", "en_female_whisper", "en_male_angry", "en_male_narrator_1", "en_male_narrator_2",
                "de_female_standard", "de_male_standard", "es_male_standard_1", "es_male_standard_2", "fr_female_standard",
                "fr_male_standard", "it_male_expressive", "it_male_standard", "pl_male_standard", "pt_female_standard", "pt_male_standard"};
    if (is(f, "kitten_tts_mini2"))   // voice_languages in its GGUF's config, without Japanese
        return {"en.eleanor", "en.martha", "en.serena", "en.iris", "en.grace", "en.edith", "en.diana", "en.otis", "en.vincent", "en.max", "en.danny",
                "de.lena", "de.greta", "de.jonas", "de.felix", "de.eleanor", "de.martha", "de.serena", "de.iris", "de.grace", "de.edith", "de.diana", "de.otis", "de.vincent",
                "es.lucia", "es.carmen", "es.javier", "es.diego", "es.eleanor", "es.martha", "es.serena", "es.iris", "es.grace", "es.edith", "es.diana", "es.otis", "es.vincent",
                "it.giulia", "it.chiara", "it.marco", "it.luca", "it.eleanor", "it.martha", "it.serena", "it.iris", "it.grace", "it.edith", "it.diana", "it.otis", "it.vincent",
                "pt.beatriz", "pt.camila", "pt.rafael", "pt.thiago", "pt.eleanor", "pt.martha", "pt.serena", "pt.iris", "pt.grace", "pt.edith", "pt.diana", "pt.otis", "pt.vincent",
                "ru.anastasia", "ru.natasha", "ru.dmitri", "ru.ivan", "ru.eleanor", "ru.martha", "ru.serena", "ru.iris", "ru.grace", "ru.edith", "ru.diana", "ru.otis", "ru.vincent",
                "hi.priya", "hi.ananya", "hi.arjun", "hi.vikram", "da.freja", "da.mads", "da.rasmus",
                "fi.aino", "fi.helmi", "fi.eero", "fi.juho", "fi.ville",
                "fr.camille", "fr.chloe", "fr.manon", "fr.louis", "fr.antoine", "fr.julien", "fr.mathis", "fr.etienne",
                "ko.seoyeon", "ko.minjun", "ko.jihoon", "nl.sanne", "nl.fenna", "nl.daan", "nl.bram", "nl.joris",
                "sv.astrid", "sv.elsa", "sv.oskar", "sw.zawadi", "sw.neema", "sw.baraka", "sw.juma", "tr.elif", "tr.zeynep"};
    if (is(f, "tiny_voca")) return {"M2", "F2"};                                                            // B§1.6
    if (is(f, "ming3_tts")) return {"US_Emma", "US_James", "UK_George", "UK_Charlotte"};   // ming3_tts.json:138-148
    if (is(f, "m5_tts_customvoice")) return {"1"};                                        // m5_tts.json:137-146
    if (is(f, "magpie_tts")) return {"Aria", "Jason", "John", "Leo", "Sofia"};             // magpie_tts.json:49-61
    if (is(f, "plapre")) return {"tor", "ida", "liv", "ask", "kaj"};                       // plapre.json:230-237
    if (is(f, "lfm2_audio_en")) return {"us_male", "us_female", "uk_male", "uk_female"};    // lfm2_audio.json:359-364
    if (is(f, "neutts")) return {"emily", "dave", "greta", "jo", "juliette", "mateo", "paul", "sophie", "steven"};   // neutts.json:34-50
    if (is(f, "voxtral_tts"))   // voxtral_tts.json:43-66, its voice_id enum, the default (casual_male) moved to the front (B4§6.3)
        return {"casual_male", "casual_female", "cheerful_female", "neutral_female", "neutral_male", "pt_male", "pt_female",
                "nl_male", "nl_female", "it_male", "it_female", "fr_male", "fr_female", "es_male", "es_female", "de_male",
                "de_female", "ar_male", "hi_male", "hi_female"};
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
bool takes_espeak_option(const FamilyInfo &f) { return f.engine_family == std::string_view("kitten_tts") || is(f, "kale_tts") || is(f, "inflect_v2") || is(f, "piper_tts") || is_sanotts(f) || is(f, "zipvoice"); }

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

}  // namespace

bool needs_espeak(const FamilyInfo &f) { return is(f, "kokoro_tts") || is(f, "chotu_tts"); }   // both read AUDIOCPP_ESPEAK_DATA

namespace {
namespace fs = std::filesystem;

// The ACE types and access rights acl_distrust reads, as winnt.h defines them (checked below on Windows), so the verdict
// is the same code, and tested, on every platform.
constexpr uint8_t kAllowedAce = 0, kDeniedAce = 1;
constexpr uint32_t kWriteData = 0x0002, kAppendData = 0x0004, kWriteEa = 0x0010, kDeleteChild = 0x0040,
                   kWriteAttributes = 0x0100, kDelete = 0x00010000, kWriteDac = 0x00040000, kWriteOwner = 0x00080000,
                   kGenericAll = 0x10000000, kGenericWrite = 0x40000000;
#if defined(_WIN32)
static_assert(kAllowedAce == ACCESS_ALLOWED_ACE_TYPE && kDeniedAce == ACCESS_DENIED_ACE_TYPE, "ACE types as winnt.h has them");
static_assert(kWriteData == FILE_WRITE_DATA && kAppendData == FILE_APPEND_DATA && kWriteEa == FILE_WRITE_EA &&
                  kDeleteChild == FILE_DELETE_CHILD && kWriteAttributes == FILE_WRITE_ATTRIBUTES && kDelete == DELETE &&
                  kWriteDac == WRITE_DAC && kWriteOwner == WRITE_OWNER && kGenericAll == GENERIC_ALL && kGenericWrite == GENERIC_WRITE,
              "access rights as winnt.h has them");
#endif

// What eSpeak-ng appends to path_home when it opens a file below it, at most (espeak_path_home): eSpeak-ng 1.52.0's data
// has no longer relative path than /lang/sit/yue-Latn-jyutping, 27 bytes; 32 leave a little room.
constexpr std::size_t kEspeakFileRoom = 32;

// This user, or an account that controls the machine anyway: SYSTEM, Administrators, TrustedInstaller.
bool trusted_sid(const std::string &sid, const std::string &user) {
    return sid == user || sid == "S-1-5-18" || sid == "S-1-5-32-544" ||
           sid == "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
}

#if defined(_WIN32)
// `bytes` read in the code page `code_page` are valid there and spell exactly `wide`.
bool decodes_as(const std::string &bytes, UINT code_page, const std::wstring &wide) {
    if (bytes.empty()) return wide.empty();
    if (bytes.size() > 0x7fffffff) return false;
    const int size = static_cast<int>(bytes.size());
    const int n = MultiByteToWideChar(code_page, MB_ERR_INVALID_CHARS, bytes.data(), size, nullptr, 0);
    if (n <= 0) return false;
    std::wstring out(static_cast<size_t>(n), L'\0');
    return MultiByteToWideChar(code_page, MB_ERR_INVALID_CHARS, bytes.data(), size, &out[0], n) == n && out == wide;
}

// eSpeak-ng opens the espeak-ng-data folder `data` when the UTF-8 spelling of its parent, which audio.cpp hands it
// (espeak_phonemizer.cpp:105-107), reads back as that parent in both of the code pages eSpeak-ng's readers decode it in:
// - the CRT's narrow stat (speech.c:247-259, common.c:43-48), in the CRT locale's code page when that is UTF-8, else the
//   file APIs' one. std::filesystem::path(std::string) decodes in that same code page, so it stands in for the stat;
// - FindFirstFileA, which lists the voices (voices.c:1188-1215), in the file APIs' code page (ANSI, or OEM after
//   SetFileApisToOEM) whatever the CRT locale.
// In practice: an ASCII parent, or a UTF-8 code page (a manifest's activeCodePage, or the system-wide setting).
bool utf8_parent_reads_back(const fs::path &data) {
    try {
        std::error_code ec;
        const fs::path parent = fs::absolute(data, ec).lexically_normal().parent_path();   // as audio.cpp makes it
        if (ec) return false;
        const std::string utf8 = parent.u8string();
        return fs::path(utf8).native() == parent.native() &&
               decodes_as(utf8, AreFileApisANSI() ? CP_ACP : CP_OEMCP, parent.native());
    } catch (const std::exception &) {
        return false;   // bytes the CRT's code page cannot decode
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

// A SID's string form (S-1-5-...), which is ASCII; "" if Windows cannot give one.
std::string sid_string(PSID sid) {
    LPWSTR w = nullptr;
    if (!sid || !ConvertSidToStringSidW(sid, &w)) return "";
    std::string out;
    for (const wchar_t *c = w; *c; ++c) out += static_cast<char>(*c);
    LocalFree(w);
    return out;
}

// The SID of this process's user; "" if Windows cannot tell.
std::string current_user_sid() {
    HANDLE token = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return "";
    DWORD size = 0;
    GetTokenInformation(token, TokenUser, nullptr, 0, &size);
    std::vector<unsigned char> buf(size);
    std::string out;
    if (size && GetTokenInformation(token, TokenUser, buf.data(), size, &size))
        out = sid_string(reinterpret_cast<TOKEN_USER *>(buf.data())->User.Sid);
    CloseHandle(token);
    return out;
}

// distrust's check on a handle to the folder itself (opened without following a reparse point): its attributes, then its
// owner and DACL (acl_distrust).
std::string handle_distrust(HANDLE h, const std::string &user, bool own) {
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(h, &info)) return "Windows cannot read its attributes";
    if (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) return "it is a reparse point (a junction or symbolic link)";
    if (!(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) return "it is not a folder";
    PSID owner = nullptr;
    PACL dacl = nullptr;
    PSECURITY_DESCRIPTOR sd = nullptr;
    if (GetSecurityInfo(h, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &owner, nullptr, &dacl, nullptr,
                        &sd) != ERROR_SUCCESS) {
        if (sd) LocalFree(sd);
        return "Windows cannot read its owner and permissions";
    }
    std::string why;
    std::vector<AccessEntry> entries;
    for (DWORD i = 0; dacl && i < dacl->AceCount; ++i) {
        void *entry = nullptr;
        if (!GetAce(dacl, i, &entry)) {
            why = "Windows cannot read its DACL";
            break;
        }
        const ACE_HEADER *ace = static_cast<const ACE_HEADER *>(entry);
        AccessEntry e;
        e.type = ace->AceType;
        e.flags = ace->AceFlags;
        if (ace->AceType == ACCESS_ALLOWED_ACE_TYPE) {   // the only kind whose mask and SID acl_distrust reads
            const ACCESS_ALLOWED_ACE *allowed = static_cast<const ACCESS_ALLOWED_ACE *>(entry);
            e.mask = allowed->Mask;
            e.sid = sid_string(reinterpret_cast<PSID>(const_cast<DWORD *>(&allowed->SidStart)));
        }
        entries.push_back(std::move(e));
    }
    if (why.empty()) why = acl_distrust(sid_string(owner), dacl ? &entries : nullptr, user, own);   // owner, dacl point into sd
    LocalFree(sd);
    return why;
}

// EspeakPlatform::distrust. The folder is opened without following a reparse point, so the attributes, owner and DACL
// read are all of `dir` itself.
std::string windows_distrust(const fs::path &dir, const std::string &user, bool own) {
    const HANDLE h = CreateFileW(dir.c_str(), READ_CONTROL | FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                 nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (h == INVALID_HANDLE_VALUE) return "Windows cannot open it (error " + std::to_string(GetLastError()) + ")";
    const std::string why = handle_distrust(h, user, own);
    CloseHandle(h);
    return why;
}

// EspeakPlatform::pin. The hold asks for FILE_TRAVERSE, so Windows records its share mode, and that leaves out
// FILE_SHARE_DELETE: while it is open no one may open the folder for DELETE, and renaming or deleting it needs exactly
// that, whatever DACL or delete-child right on %ProgramData% allows them (a process's current folder is held the same
// way). What goes on inside it needs no DELETE on the folder itself: making, filling, renaming and removing the folders
// in it (CreateDirectoryW, copying, MoveFileExW from one child to another, remove_all of a child) open only those
// children for DELETE, and the folder only to add to it (write access, which FILE_SHARE_WRITE allows, sharing the read
// the hold asks for). This user's other processes hold it with the same access and sharing, which allow each other;
// opens that ask only for attributes or READ_CONTROL (distrust's) are never share-checked.
// The handles are never closed: eSpeak-ng opens files below the folder by path for the rest of the process.
std::string windows_pin(const fs::path &dir, const std::string &user) {
    struct Holds {
        std::mutex m;
        std::map<std::wstring, HANDLE> by_path;
    };
    static Holds *const holds = new Holds;   // never destroyed, so never let go before the process ends
    const std::wstring key = dir.lexically_normal().native();
    std::lock_guard<std::mutex> lock(holds->m);
    if (const auto it = holds->by_path.find(key); it != holds->by_path.end()) return handle_distrust(it->second, user, true);
    // FILE_TRAVERSE: share modes are enforced only for opens that ask for data or DELETE access; READ_CONTROL and
    // FILE_READ_ATTRIBUTES are for the check below.
    const HANDLE h = CreateFileW(dir.c_str(), FILE_TRAVERSE | SYNCHRONIZE | READ_CONTROL | FILE_READ_ATTRIBUTES,
                                 FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
                                 FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (h == INVALID_HANDLE_VALUE) return "Windows cannot hold it open (error " + std::to_string(GetLastError()) + ")";
    const std::string why = handle_distrust(h, user, true);   // the check on the very folder now held
    if (!why.empty()) {
        CloseHandle(h);   // not ours to use: nothing reads below it
        return why;
    }
    holds->by_path.emplace(key, h);
    return "";
}

// EspeakPlatform::make_private: owned by `user`, with a protected DACL (nothing inherited) giving full control to `user`,
// SYSTEM and Administrators, which what is made in it inherits.
bool windows_make_private(const fs::path &dir, const std::string &user, std::error_code &ec) {
    const std::wstring u(user.begin(), user.end());
    const std::wstring sddl = L"O:" + u + L"D:P(A;OICI;FA;;;" + u + L")(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
    PSECURITY_DESCRIPTOR sd = nullptr;
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1, &sd, nullptr)) {
        ec = std::error_code(static_cast<int>(GetLastError()), std::system_category());
        return false;
    }
    SECURITY_ATTRIBUTES sa{sizeof sa, sd, FALSE};
    const bool made = CreateDirectoryW(dir.c_str(), &sa) != 0;
    const DWORD error = made ? ERROR_SUCCESS : GetLastError();
    LocalFree(sd);
    if (!made && error != ERROR_ALREADY_EXISTS) ec = std::error_code(static_cast<int>(error), std::system_category());
    return made;
}
#endif

// <data's parent in UTF-8>/espeak-ng-data as eSpeak-ng gets it (sk_tts_request.h, espeak_path_fits): its length in
// bytes, 0 when the path cannot be spelled.
std::size_t espeak_path_bytes(const fs::path &data) {
    try {
        std::error_code ec;
        const fs::path parent = fs::absolute(data, ec).lexically_normal().parent_path();   // as audio.cpp makes it
        return ec ? 0 : parent.u8string().size() + std::strlen("/espeak-ng-data");
    } catch (const std::exception &) {
        return 0;
    }
}

// eSpeak-ng opens the espeak-ng-data folder `data` on the platform `p`: its path fits eSpeak-ng's buffer, and eSpeak-ng's
// readers decode its spelling as that folder. Every way asks this, so a folder too long for eSpeak-ng takes the next way.
bool opens(const EspeakPlatform &p, const fs::path &data) { return espeak_path_fits(data, p.path_home) && p.opens(data); }

// The refusal when no way reaches the library's data `data` under `lib_dir`: its path is too long for eSpeak-ng's buffer
// (POSIX's only reason; on Windows its short name and the copy did not help either), or Windows cannot spell it.
std::string unreachable(std::string_view family, const fs::path &lib_dir, const fs::path &data, std::size_t path_home) {
    const std::string head = std::string(family) + " cannot reach its eSpeak-ng data under " + lib_dir.u8string() + ": ";
    if (!espeak_path_fits(data, path_home))
        return head + "the folder's path is too long for eSpeak-ng (" + std::to_string(espeak_path_bytes(data)) +
               " bytes with /espeak-ng-data; eSpeak-ng takes at most " + std::to_string(path_home - 1) + ")";
    return head + "eSpeak-ng opens folders in this system's code page and Windows offers no ASCII spelling for it";
}

// The narrow string `narrow` names exactly `folder` when read back as kitten_tts, inflect_v2, piper_tts and sanotts read their
// espeak_data_path, with std::filesystem::path(std::string) (kitten_tts/session.cpp:30-33): in the code page on Windows.
bool reads_back_as(const std::string &narrow, const fs::path &folder) {
    try {
        return fs::path(narrow).native() == folder.native();
    } catch (const std::exception &) {
        return false;   // bytes the code page cannot decode
    }
}

// An error's text for a UTF-8 message. Windows words its own in the ANSI code page, so then only its number.
std::string reason(const std::error_code &ec) {
    const std::string text = ec.message();
    for (unsigned char c : text)
        if (c >= 0x80) return "error " + std::to_string(ec.value());
    return text;
}

// FNV-1a, 64 bits. Not collision-resistant, and nothing relies on it: it only gives different data a different folder name.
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

// What comparing a copy with the library's data found. Unreadable: a file or folder could not be read, which says
// nothing about its bytes (a virus scanner can hold a fresh file for a moment).
enum class Match { Same, Differ, Unreadable };

// The regular files under `root` by relative path, sorted. Differ if anything else is there (a link, a junction).
Match list_files(const fs::path &root, std::vector<std::pair<std::string, fs::path>> &out) {
    std::error_code ec;
    for (fs::recursive_directory_iterator it(root, ec), end; !ec && it != end; it.increment(ec)) {
        std::error_code type;
        const fs::file_status st = it->symlink_status(type);
        if (type) return Match::Unreadable;
        if (fs::is_symlink(st)) return Match::Differ;
        if (fs::is_regular_file(st)) out.emplace_back(it->path().lexically_relative(root).generic_u8string(), it->path());
        else if (!fs::is_directory(st)) return Match::Differ;
    }
    if (ec) return Match::Unreadable;
    std::sort(out.begin(), out.end());
    return Match::Same;
}

Match same_bytes(const fs::path &a, const fs::path &b) {
    std::error_code ea, eb;
    const uintmax_t size_a = fs::file_size(a, ea), size_b = fs::file_size(b, eb);
    if (ea || eb) return Match::Unreadable;
    if (size_a != size_b) return Match::Differ;
    std::ifstream fa(a, std::ios::binary), fb(b, std::ios::binary);
    if (!fa || !fb) return Match::Unreadable;
    const std::streamsize n = 1 << 16;
    std::vector<char> ba(static_cast<size_t>(n)), bb(static_cast<size_t>(n));
    for (;;) {
        fa.read(ba.data(), n);
        fb.read(bb.data(), n);
        if (fa.bad() || fb.bad()) return Match::Unreadable;
        const std::streamsize got = fa.gcount();
        if (got != fb.gcount() || std::memcmp(ba.data(), bb.data(), static_cast<size_t>(got)) != 0) return Match::Differ;
        if (got < n) return Match::Same;   // both at their end
    }
}

// Whether `b` holds exactly `a`'s files, byte for byte: the check a copy must pass to be used (its stamp proves nothing).
// A file that differs settles it; one that cannot be read leaves it open.
Match same_files(const fs::path &a, const fs::path &b) {
    std::vector<std::pair<std::string, fs::path>> fa, fb;
    if (const Match m = list_files(a, fa); m != Match::Same) return m;
    if (const Match m = list_files(b, fb); m != Match::Same) return m;
    if (fa.empty() || fa.size() != fb.size()) return Match::Differ;
    bool unreadable = false;
    for (size_t i = 0; i < fa.size(); ++i) {
        if (fa[i].first != fb[i].first) return Match::Differ;
        const Match m = same_bytes(fa[i].second, fb[i].second);
        if (m == Match::Differ) return Match::Differ;
        unreadable = unreadable || m == Match::Unreadable;
    }
    return unreadable ? Match::Unreadable : Match::Same;
}

// same_files, a read error tried again for about a second before it counts: only bytes that really differ make a copy
// damaged, so a copy another of the user's processes may be using is never deleted for a file held a moment.
Match compare_patiently(const fs::path &a, const fs::path &b) {
    Match m = same_files(a, b);
    for (int attempt = 1; attempt < 20 && m == Match::Unreadable; ++attempt) {
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
        m = same_files(a, b);
    }
    return m;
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

bool present(const fs::path &f) {
    std::error_code ec;
    return fs::exists(fs::symlink_status(f, ec));   // a link counts as there, whatever it points at
}

// A copy in place, <dir>/espeak-ng-data (`target`) of the library's `data`: Missing, Whole (trusted folders, the library's
// bytes), Damaged (trusted, other bytes: to be replaced), Unreadable (trusted, but a file stays unreadable: never deleted,
// as another process may be using it) or Unsafe (a folder below that is not this user's: never deleted through; `at` and
// `why` say which and why). The check the copy path makes of a copy it finds, and every load of one it remembers
// (reach_espeak_data).
enum class CopyState { Missing, Whole, Damaged, Unreadable, Unsafe };
struct CopyCheck {
    CopyState   state = CopyState::Missing;
    fs::path    at;
    std::string why;
};
CopyCheck check_copy(const fs::path &data, const fs::path &dir, const fs::path &target, const EspeakPlatform &p) {
    if (!present(dir)) return {CopyState::Missing, {}, {}};
    for (const fs::path &f : {dir, target}) {
        if (!present(f)) return {CopyState::Damaged, {}, {}};
        if (std::string why = p.distrust ? p.distrust(f, p.user, false) : ""; !why.empty()) return {CopyState::Unsafe, f, why};
    }
    switch (compare_patiently(data, target)) {
    case Match::Same: return {CopyState::Whole, {}, {}};
    case Match::Differ: return {CopyState::Damaged, {}, {}};
    case Match::Unreadable: break;
    }
    return {CopyState::Unreadable, {}, {}};
}

// The Copy way (sk_tts_request.h): <copy_root>/Sokuji-<user>/espeak-<stamp>/espeak-ng-data, in folders only this user
// controls. Each load that needs a copy makes its own in a temporary sibling inside the user's folder and checks it, then
// renames it into place; a load that loses the race finds the winner's copy whole and uses it.
EspeakReach copy_espeak_data(std::string_view family, const fs::path &lib_dir, const fs::path &data, const EspeakPlatform &p) {
    const auto refuse = [&](const std::string &why) {
        EspeakReach no;
        no.error = unreachable(family, lib_dir, data, p.path_home) + why;
        return no;
    };
    if (p.copy_root.empty() || p.user.empty() || !p.distrust || !p.make_private || !p.pin) return refuse("");
    const fs::path &root = p.copy_root;
    const std::string stamp = content_stamp(data);
    if (stamp.empty()) return refuse(", and the files under " + data.u8string() + " cannot be read to copy them");
    // The names below the root are ASCII (Sokuji-<SID>, a hex stamp), so this decides for each of them: %ProgramData% itself
    // must be spelled in the code page, and the longest of them must fit eSpeak-ng's buffer. Nothing is made before it.
    const fs::path longest = root / ("Sokuji-" + p.user + "-9") / ("espeak-" + stamp) / "espeak-ng-data";
    if (!opens(p, longest))
        return refuse(espeak_path_fits(longest, p.path_home) ? ""
                                                             : ", and a copy under " + root.u8string() + " would be too long for eSpeak-ng");
    const auto failed = [&](const std::string &why) {
        return refuse(", and copying the data to " + root.u8string() + " failed: " + why);
    };
    const auto unsafe = [&](const fs::path &folder, const std::string &why) {
        return refuse(", and " + folder.u8string() + " is not safe to copy it to: " + why);
    };

    // The user's folder: the first of Sokuji-<user>, Sokuji-<user>-2 ... -9 that is this user's alone, made so when missing.
    // One that is not is left alone: another account may have made it to plant data there. The one used is held from its
    // check on (pin), so no one can rename it away and put another in its place, whatever %ProgramData%'s DACL allows.
    fs::path mine;
    std::string first_why;
    for (int k = 1; k <= 9 && mine.empty(); ++k) {
        const fs::path candidate = root / ("Sokuji-" + p.user + (k == 1 ? "" : "-" + std::to_string(k)));
        std::error_code made;
        if (!present(candidate) && !p.make_private(candidate, p.user, made) && made) return failed(reason(made));
        const std::string why = p.pin(candidate, p.user);
        if (why.empty()) mine = candidate;
        else if (first_why.empty()) first_why = candidate.u8string() + ": " + why;
    }
    if (mine.empty())
        return refuse(", and no folder Sokuji-" + p.user + " under " + root.u8string() + " is this user's alone (" + first_why + ")");

    const fs::path dir = mine / ("espeak-" + stamp);
    const fs::path target = dir / "espeak-ng-data";
    if (!opens(p, target)) return refuse("");
    const auto unreadable = [&] {
        return refuse(", and " + target.u8string() + " cannot be read to compare it with " + data.u8string());
    };
    // The copy in place (check_copy): a whole one is used, a missing or damaged one (re)made, any other refused.
    EspeakReach r;
    r.folder = target;
    r.way = EspeakWay::Copy;
    CopyCheck in_place = check_copy(data, dir, target, p);
    switch (in_place.state) {
    case CopyState::Whole: return r;
    case CopyState::Unsafe: return unsafe(in_place.at, in_place.why);
    case CopyState::Unreadable: return unreadable();
    case CopyState::Missing:
    case CopyState::Damaged: break;
    }

    std::error_code ec;
    const fs::path tmp = mine / ("espeak-" + stamp + ".tmp-" + unique_suffix());
    fs::remove_all(tmp, ec);   // a folder of this very name is a crashed run's leftover: no running process has this id
    fs::create_directory(tmp, ec);
    if (!ec) fs::copy(data, tmp / "espeak-ng-data", fs::copy_options::recursive, ec);
    if (ec || compare_patiently(data, tmp / "espeak-ng-data") != Match::Same) {
        remove_folder(tmp);
        return failed(ec ? reason(ec) : "the copy in " + tmp.u8string() + " does not match the data");
    }
    // A virus scanner can still hold a file of the fresh copy, which makes Windows refuse the rename for a moment: retried.
    for (int attempt = 0; attempt < 40; ++attempt) {
        if (rename_folder(tmp, dir)) {
            for (const fs::path &f : {dir, target})
                if (std::string why = p.distrust(f, p.user, false); !why.empty()) return unsafe(f, why);
            return r;
        }
        in_place = check_copy(data, dir, target, p);   // another load's copy may be in place
        switch (in_place.state) {
        case CopyState::Whole: remove_folder(tmp); return r;
        case CopyState::Unsafe: remove_folder(tmp); return unsafe(in_place.at, in_place.why);
        case CopyState::Unreadable: remove_folder(tmp); return unreadable();
        case CopyState::Damaged: {
            std::error_code ignored;
            fs::remove_all(dir, ignored);   // replaced on the next attempt
            break;
        }
        case CopyState::Missing: break;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    remove_folder(tmp);
    return failed("cannot rename " + tmp.u8string() + " to " + dir.u8string());
}
}  // namespace

EspeakPlatform this_platform() {
    EspeakPlatform p;
#if defined(_WIN32)
    p.path_home = espeak_path_home(MAX_PATH);   // eSpeak-ng's narrow file calls stop there, unless long paths are on
#elif defined(PATH_MAX)
    p.path_home = espeak_path_home(PATH_MAX);
#else
    p.path_home = kEspeakPathHome;
#endif
#if defined(_WIN32)
    p.opens = utf8_parent_reads_back;
    p.short_name = short_name;
    p.user = current_user_sid();
    p.distrust = windows_distrust;
    p.make_private = windows_make_private;
    p.pin = windows_pin;
    if (!p.user.empty()) p.copy_root = program_data();
    // The CRT's own environment, which audio.cpp's getenv reads (the same module and CRT).
    p.set_variable = [](const std::string &utf8) { return _putenv_s("AUDIOCPP_ESPEAK_DATA", utf8.c_str()) == 0; };
#else
    p.opens = [](const std::filesystem::path &) { return true; };   // the stat takes the UTF-8 bytes as they are
    p.short_name = [](const std::filesystem::path &dir) { return dir; };
    p.set_variable = [](const std::string &utf8) { return setenv("AUDIOCPP_ESPEAK_DATA", utf8.c_str(), 1) == 0; };
#endif
    return p;
}

std::string acl_distrust(const std::string &owner, const std::vector<AccessEntry> *dacl, const std::string &user, bool own) {
    // A SID Windows could not name is no one's, not even when the user's could not be named either.
    if (owner.empty() || (own ? owner != user : !trusted_sid(owner, user)))
        return "it is owned by " + (owner.empty() ? std::string("an unknown account") : owner) + ", not by " +
               (own ? "this user" : "this user, SYSTEM, Administrators or TrustedInstaller");
    if (!dacl) return "it has no DACL, so everyone may do anything with it";
    // Anyone else allowed any of these could change what eSpeak-ng reads: it parses every file in voices/ and lang/
    // (voices.c:1188-1215), so adding one is as bad as swapping one. The same for the user's folder and every folder below.
    const uint32_t risky = kWriteData | kAppendData | kWriteEa | kWriteAttributes | kDeleteChild | kDelete | kWriteDac |
                           kWriteOwner | kGenericWrite | kGenericAll;
    for (const AccessEntry &e : *dacl) {
        if (e.type == kDeniedAce) continue;   // it only takes rights away
        if (e.type != kAllowedAce) return "its DACL has an entry of a kind this check does not read";
        // An inherit-only entry counts too: it is not this folder's own, but everything later made in it gets it.
        if ((e.mask & risky) && (e.sid.empty() || !trusted_sid(e.sid, user)))
            return (e.sid.empty() ? std::string("an unknown account") : e.sid) + " may change what is in it, or its permissions";
    }
    return "";
}

EspeakPlatform this_process() {
    // Made once and never destroyed: a load on another thread may still be using it while the process exits.
    static const std::shared_ptr<EspeakMemo> *const memo = new std::shared_ptr<EspeakMemo>(std::make_shared<EspeakMemo>());
    EspeakPlatform p = this_platform();
    p.memo = *memo;
    return p;
}

const std::size_t kEspeakPathHome = SK_ESPEAK_PATH_HOME;
std::size_t espeak_path_home(std::size_t path_max) {
    return path_max > kEspeakFileRoom ? std::min(kEspeakPathHome, path_max - kEspeakFileRoom) : 1;   // 1: nothing fits
}
bool espeak_path_fits(const std::filesystem::path &data, std::size_t path_home) {
    if (path_home == 0) return true;
    const std::size_t bytes = espeak_path_bytes(data);
    return bytes != 0 && bytes < path_home;   // snprintf keeps path_home - 1 bytes and the NUL
}

std::string espeak_data_stamp(const std::filesystem::path &data) { return content_stamp(data); }

const char *describe(EspeakWay way) {
    switch (way) {
    case EspeakWay::UserSetting: return "the user's AUDIOCPP_ESPEAK_DATA";
    case EspeakWay::BesideLibrary: return "beside the library";
    case EspeakWay::ShortName: return "the library folder's 8.3 short name";
    case EspeakWay::Copy: return "a copy, as the library folder has no spelling eSpeak-ng opens";
    }
    return "";
}

std::string espeak_note(std::string_view family, const EspeakReach &r) {
    if (!r.error.empty() || r.noted || (r.way != EspeakWay::ShortName && r.way != EspeakWay::Copy)) return "";
    return std::string(family) + " reads its eSpeak-ng data as " + r.folder.u8string() + " (" + describe(r.way) +
           "): eSpeak-ng opens folders in this system's code page";
}

namespace {
// reach_espeak_data's lookup itself, asking the platform's hooks.
EspeakReach find_espeak_data(std::string_view family, const fs::path &lib_dir, const EspeakPlatform &p) {
    EspeakReach r;
    const fs::path data = lib_dir / "espeak-ng-data";
    std::error_code ec;
    if (!fs::is_regular_file(data / "phontab", ec)) {
        r.error = std::string(family) + " needs eSpeak-ng data: " + (data / "phontab").u8string() + " is missing";
        return r;
    }
    if (opens(p, data)) {
        r.folder = data;
        return r;
    }
    // Only lib_dir is shortened: audio.cpp refuses a data folder not named espeak-ng-data.
    const fs::path shortened = p.short_name(lib_dir) / "espeak-ng-data";
    if (shortened != data && fs::is_regular_file(shortened / "phontab", ec) && opens(p, shortened)) {
        r.folder = shortened;
        r.way = EspeakWay::ShortName;
        return r;
    }
    if (!p.copy_root.empty()) return copy_espeak_data(family, lib_dir, data, p);
    r.error = unreachable(family, lib_dir, data, p.path_home);
    return r;
}

// For a load that is about to use `r`, the folder reach_espeak_data gave it for lib_dir: whether an earlier load of this
// process already gave its warning (EspeakMemo::noted), marking it given now if not. Asked only once a load is sure to
// use the folder, so one refused after its lookup leaves the warning to the next load. No memo: never given before.
bool noted_before(const EspeakReach &r, std::string_view family, const fs::path &lib_dir, const EspeakPlatform &p) {
    if (!p.memo || espeak_note(family, r).empty()) return false;
    std::lock_guard<std::mutex> lock(p.memo->mutex);
    return !p.memo->noted.insert(lib_dir).second;
}
}  // namespace

EspeakReach reach_espeak_data(std::string_view family, const std::filesystem::path &lib_dir, const EspeakPlatform &p) {
    if (!p.memo) return find_espeak_data(family, lib_dir, p);
    // Held through the lookup: a load racing this one waits for its folder instead of copying and checking the data again.
    std::lock_guard<std::mutex> lock(p.memo->mutex);
    if (const auto it = p.memo->found.find(lib_dir); it != p.memo->found.end()) {
        // A remembered copy is used only if it still passes the check the copy path makes of a copy it finds (check_copy):
        // another of the user's processes, a cleaner or a failing disk may have changed it since. One that does not is
        // looked up again below, by the copy path, which repairs it (or refuses).
        const EspeakReach &kept = it->second;
        if (kept.way != EspeakWay::Copy ||
            check_copy(lib_dir / "espeak-ng-data", kept.folder.parent_path(), kept.folder, p).state == CopyState::Whole) {
            EspeakReach r = kept;
            r.remembered = true;
            return r;
        }
        p.memo->found.erase(it);
    }
    EspeakReach r = find_espeak_data(family, lib_dir, p);
    if (r.error.empty()) p.memo->found.emplace(lib_dir, r);   // never a refusal: the next load looks again
    return r;
}

EspeakReach ensure_espeak_data(const std::filesystem::path &lib_dir, const EspeakPlatform &platform) {
    EspeakReach r;
    // Copied at once: on Windows, setting the variable (another load's, below) frees the string getenv returned.
    const char *got = std::getenv("AUDIOCPP_ESPEAK_DATA");
    const std::string set = got ? got : "";
    const auto set_here = [&] {   // by an earlier load of this process, not by the user
        if (!platform.memo) return false;
        std::lock_guard<std::mutex> lock(platform.memo->mutex);
        return !platform.memo->variable.empty() && platform.memo->variable == set;
    };
    if (!set.empty() && !set_here()) {   // the user's own choice stands
        r.way = EspeakWay::UserSetting;
        return r;
    }
    r = reach_espeak_data("kokoro_tts", lib_dir, platform);
    if (!r.error.empty()) return r;
    // audio.cpp reads it back with u8path(getenv(...)) (g2p_multilingual.cpp:88-93), so it gets the UTF-8 spelling;
    // path::string() would be the ANSI code page on Windows.
    const std::string value = r.folder.u8string();
    // Written only when it changes: audio.cpp reads it on every Kokoro synthesis (g2p_multilingual.cpp:90-94), and
    // Windows' _putenv_s frees the string an earlier getenv returned, which another Kokoro handle may be reading.
    // Unset, Kokoro would fall back to audio.cpp's own lookup, which this was all to avoid: refused instead.
    if (value != set && (!platform.set_variable || !platform.set_variable(value))) {
        EspeakReach no;
        no.error = "kokoro_tts cannot hand audio.cpp its eSpeak-ng data " + value + ": setting AUDIOCPP_ESPEAK_DATA failed";
        return no;
    }
    if (platform.memo) {
        std::lock_guard<std::mutex> lock(platform.memo->mutex);
        platform.memo->variable = value;
    }
    r.noted = noted_before(r, "kokoro_tts", lib_dir, platform);   // the load uses the folder now: its warning is due
    return r;
}

SessionPlan plan_session(const FamilyInfo &f, const SessionInputs &in, const EspeakPlatform *espeak) {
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
        // The folder Kokoro gets, found the same way (as it is, lib_dir's 8.3 short name, or this user's private copy), so
        // the one eSpeak-ng runtime audio.cpp keeps is not re-opened between them; a refusal refuses this load the same way.
        EspeakPlatform machine;
        if (!espeak) {
            machine = this_process();
            espeak = &machine;
        }
        EspeakReach r = reach_espeak_data(f.name, in.lib_dir, *espeak);
        if (!r.error.empty()) {
            s.error = r.error;
            return s;
        }
        // Every folder reach_espeak_data chooses has a parent whose UTF-8 spelling reads back in the code page (in practice
        // ASCII, or a UTF-8 code page), so the family's narrow path() reads the folder's UTF-8 spelling back as that folder.
        // That reader is the one that would otherwise open another folder, so it is checked all the same.
        const std::string value = r.folder.u8string();
        if (!reads_back_as(value, r.folder)) {
            s.error = unreachable(f.name, in.lib_dir, r.folder, espeak->path_home);   // it fits: the code page's wording
            return s;
        }
        s.options[std::string(f.engine_family) + ".espeak_data_path"] = value;
        r.noted = noted_before(r, f.name, in.lib_dir, *espeak);   // the load uses the folder now: its warning is due
        s.note = espeak_note(f.name, r);
    }
    if (is(f, "sopro_tts")) s.options["sopro_tts.voice_cache_slots"] = "1";
    // Offline, v5 speaks a whole text in one clip and decodes it in one graph, whose largest buffer grows by some 90 MB a
    // second: a clip past about 45 s was refused by a GPU that binds 4 GB at most (RTX 4070 SUPER). Longer clips than one
    // window (10 s, plus the decoder's default 16 frames of context a side) are decoded window by window, as streaming does.
    if (is(f, "irodori_tts_v5")) s.options["irodori_tts_v5.codec_decode_chunk_steps"] = "250";
    // audio.cpp's auto is already on for CPU and Vulkan and off only on Metal; upstream says the f32 path mispronounces and
    // repeats, so on changes Metal alone (B4, breeze_tts/generator.cpp:51-68).
    if (is(f, "breeze_tts")) s.options["breeze_tts.bf16_activations"] = "on";
    return s;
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

namespace {

// Ideographs, kana and hangul (and the marks that go with them): Qwen3-TTS says each in about a third of a second.
bool cjk_like(uint32_t c) {
    return (c >= 0x1100 && c <= 0x11FF) ||     // Hangul Jamo
           (c >= 0x2E80 && c <= 0x2FDF) ||     // CJK and Kangxi radicals
           (c >= 0x3005 && c <= 0x3007) ||     // 々 〆 〇
           (c >= 0x3021 && c <= 0x3029) || (c >= 0x3038 && c <= 0x303B) ||
           (c >= 0x3041 && c <= 0x30FF) ||     // Hiragana, Katakana
           (c >= 0x3130 && c <= 0x318F) ||     // Hangul compatibility jamo
           (c >= 0x31F0 && c <= 0x31FF) ||     // Katakana phonetic extensions
           (c >= 0x3400 && c <= 0x4DBF) ||     // CJK extension A
           (c >= 0x4E00 && c <= 0x9FFF) ||     // CJK unified ideographs
           (c >= 0xA960 && c <= 0xA97F) ||     // Hangul Jamo extended A
           (c >= 0xAC00 && c <= 0xD7FF) ||     // Hangul syllables, Jamo extended B
           (c >= 0xF900 && c <= 0xFAFF) ||     // CJK compatibility ideographs
           (c >= 0xFF66 && c <= 0xFF9F) ||     // halfwidth katakana
           (c >= 0xFFA0 && c <= 0xFFDC) ||     // halfwidth hangul
           (c >= 0x1B000 && c <= 0x1B16F) ||   // kana supplement and extensions
           (c >= 0x20000 && c <= 0x3134F);     // CJK extensions B-H, compatibility supplement
}

// ASCII 0-9 and full-width ０-９ (U+FF10-U+FF19).
bool digit(uint32_t c) { return (c >= '0' && c <= '9') || (c >= 0xFF10 && c <= 0xFF19); }

// The code point that starts at text[at] and its length in bytes. An invalid byte (a stray continuation byte, a lead
// byte without its continuation bytes, the lead byte of a sequence that is not UTF-8: an overlong form, a UTF-16
// surrogate, a code point past U+10FFFF) is not valid and one byte long, so a reader steps past it.
struct CodePoint { uint32_t c = 0; size_t n = 1; bool valid = false; };
CodePoint code_point_at(std::string_view text, size_t at) {
    const auto b = static_cast<unsigned char>(text[at]);
    const size_t n = b < 0x80 ? 1 : (b >> 5) == 0x6 ? 2 : (b >> 4) == 0xE ? 3 : (b >> 3) == 0x1E ? 4 : 0;
    CodePoint out;
    if (n == 0 || at + n > text.size()) return out;
    uint32_t c = n == 1 ? b : n == 2 ? (b & 0x1F) : n == 3 ? (b & 0x0F) : (b & 0x07);
    for (size_t k = 1; k < n; ++k) {
        const auto cont = static_cast<unsigned char>(text[at + k]);
        if ((cont >> 6) != 0x2) return out;
        c = (c << 6) | (cont & 0x3F);
    }
    static constexpr uint32_t kShortest[] = {0, 0, 0x80, 0x800, 0x10000};   // the least code point each length spells
    if (c < kShortest[n] || (c >= 0xD800 && c <= 0xDFFF) || c > 0x10FFFF) return out;
    return {c, n, true};
}

// A CJK ideograph as Qwen3-ForcedAligner tells one (its is_cjk, qwen3_forced_aligner/processor.cpp:58-66).
bool aligner_ideograph(uint32_t c) {
    return (c >= 0x4E00 && c <= 0x9FFF) || (c >= 0x3400 && c <= 0x4DBF) || (c >= 0x20000 && c <= 0x2A6DF) ||
           (c >= 0x2A700 && c <= 0x2B73F) || (c >= 0x2B740 && c <= 0x2B81F) || (c >= 0x2B820 && c <= 0x2CEAF) ||
           (c >= 0xF900 && c <= 0xFAFF);
}

// Kana: Hiragana, Katakana (but its middle dot U+30FB, which Chinese text uses too), the phonetic extensions, halfwidth
// katakana, and the kana supplement and extensions.
bool kana(uint32_t c) {
    return (c >= 0x3041 && c <= 0x309F) || (c >= 0x30A0 && c <= 0x30FF && c != 0x30FB) || (c >= 0x31F0 && c <= 0x31FF) ||
           (c >= 0xFF66 && c <= 0xFF9F) || (c >= 0x1B000 && c <= 0x1B16F);
}

// The letters (Unicode category L, as of Unicode 15.0) among General Punctuation through Miscellaneous Symbols and Arrows
// and Supplemental Punctuation: superscript and subscript letters, the Letterlike Symbols' letters (ℂ, ℓ, Ω OHM SIGN,
// K KELVIN SIGN, Å ANGSTROM SIGN, ℹ, ...), the reversed Roman numeral's Ↄ ↄ, and the vertical tilde.
bool symbol_block_letter(uint32_t c) {
    return c == 0x2071 || c == 0x207F || (c >= 0x2090 && c <= 0x209C) || c == 0x2102 || c == 0x2107 ||
           (c >= 0x210A && c <= 0x2113) || c == 0x2115 || (c >= 0x2119 && c <= 0x211D) || c == 0x2124 || c == 0x2126 ||
           c == 0x2128 || (c >= 0x212A && c <= 0x212D) || (c >= 0x212F && c <= 0x2139) || (c >= 0x213C && c <= 0x213F) ||
           (c >= 0x2145 && c <= 0x2149) || c == 0x214E || c == 0x2183 || c == 0x2184 || c == 0x2E2F;
}

// A non-ASCII character that is not a letter: from the blocks a transcript's punctuation, symbols, spaces and digits come
// from (Latin-1's but ª µ º; General Punctuation through Miscellaneous Symbols and Arrows and Supplemental Punctuation but
// their letters, symbol_block_letter; CJK Symbols and Punctuation but its letters 々 〆 〱-〵 〻 〼; the variation
// selectors; the vertical, compatibility and small forms; the full-width forms but their letters; the byte order mark;
// emoji and the other pictographs). ZipVoice's front end never reads one as a letter, so none of them makes a transcript
// unusable. Any other non-ASCII character counts as a letter, of a script ZipVoice does not read.
bool not_a_letter(uint32_t c) {
    if (symbol_block_letter(c)) return false;
    return (c >= 0x80 && c <= 0xBF && c != 0xAA && c != 0xB5 && c != 0xBA) || c == 0xD7 || c == 0xF7 ||
           (c >= 0x2000 && c <= 0x2BFF) || (c >= 0x2E00 && c <= 0x2E7F) ||
           (c >= 0x3000 && c <= 0x303F && c != 0x3005 && c != 0x3006 && !(c >= 0x3031 && c <= 0x3035) && c != 0x303B && c != 0x303C) ||
           (c >= 0xFE00 && c <= 0xFE1F) || (c >= 0xFE30 && c <= 0xFE6F) || (c >= 0xFF01 && c <= 0xFF20) ||
           (c >= 0xFF3B && c <= 0xFF40) || (c >= 0xFF5B && c <= 0xFF65) || (c >= 0xFFE0 && c <= 0xFFEE) || c == 0xFEFF ||
           (c >= 0x1F000 && c <= 0x1FAFF);
}

}  // namespace

std::string outetts_reference_language(std::string_view transcript) {
    bool ideograph = false;
    for (size_t i = 0; i < transcript.size();) {
        const CodePoint cp = code_point_at(transcript, i);
        i += cp.n;
        if (!cp.valid) continue;
        if (kana(cp.c)) return "en";   // Japanese: its kanji are ideographs too
        ideograph = ideograph || aligner_ideograph(cp.c);
    }
    return ideograph ? "chinese" : "en";
}

std::string transcript_problem(const FamilyInfo &f, std::string_view transcript) {
    if (!is(f, "zipvoice")) return "";
    const char *const reads = " in the reference clip's transcript: it reads Chinese characters and ASCII letters only";
    bool readable = false;   // a Han character or an ASCII letter: what emilia_tokenizer.cpp:49-56 reads
    for (size_t i = 0; i < transcript.size();) {
        const CodePoint cp = code_point_at(transcript, i);
        const size_t at = i;
        i += cp.n;
        if (!cp.valid) {
            char byte[8];
            std::snprintf(byte, sizeof byte, "0x%02X", static_cast<unsigned>(static_cast<unsigned char>(transcript[at])));
            return std::string(f.name) + " cannot read the invalid UTF-8 byte " + byte + reads;
        }
        const bool han = cp.c >= 0x4E00 && cp.c <= 0x9FA5;
        readable = readable || han || (cp.c >= 'A' && cp.c <= 'Z') || (cp.c >= 'a' && cp.c <= 'z');
        if (cp.c < 0x80 || han || not_a_letter(cp.c)) continue;
        char code[16];
        std::snprintf(code, sizeof code, "U+%04X", static_cast<unsigned>(cp.c));
        return std::string(f.name) + " cannot read '" + std::string(transcript.substr(at, cp.n)) + "' (" + code + ")" + reads;
    }
    // Text with neither is one "other" run, which the front end drops whole (emilia_tokenizer.cpp:166-192, 272): synthesis
    // would fail on an empty token stream. "" is left to the required-transcript check.
    if (!transcript.empty() && !readable)
        return std::string(f.name) + " cannot read the reference clip's transcript: it has no Chinese characters or ASCII "
                                     "letters, the only text it reads";
    return "";
}

SeedSetting seed_setting(const char *value) {
    SeedSetting out;
    if (!value || !*value) return out;
    const std::string_view v(value);
    // Plain decimal digits only: a sign, a space or a hex prefix would be read some other way by some other parser.
    const bool digits = v.size() <= 10 && std::all_of(v.begin(), v.end(), [](unsigned char c) { return c >= '0' && c <= '9'; });
    uint64_t n = 0;
    if (digits) for (const char c : v) n = n * 10 + static_cast<uint64_t>(c - '0');
    if (!digits || n > UINT32_MAX) {
        out.error = std::string(kSeedVariable) + " must be a whole number from 0 to 4294967295, not '" + std::string(v) + "'";
        return out;
    }
    out.seed = static_cast<uint32_t>(n);
    return out;
}

namespace {
// The bits of a draw whose source threw: both clocks, an address on this call's stack and a per-process counter, mixed by
// splitmix64's finaliser, so two draws in a row differ even within one clock tick. Not cryptographic: a seed only has to
// differ from one synthesis to the next.
uint32_t fallback_bits() {
    static std::atomic<uint64_t> counter{0};
    const uint64_t n = counter.fetch_add(1, std::memory_order_relaxed);
    int on_stack = 0;
    uint64_t x = static_cast<uint64_t>(std::chrono::steady_clock::now().time_since_epoch().count());
    x ^= static_cast<uint64_t>(std::chrono::system_clock::now().time_since_epoch().count()) * 0x9E3779B97F4A7C15ull;
    x ^= static_cast<uint64_t>(reinterpret_cast<std::uintptr_t>(&on_stack));
    x += (n + 1) * 0x9E3779B97F4A7C15ull;
    x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9ull;
    x = (x ^ (x >> 27)) * 0x94D049BB133111EBull;
    x ^= x >> 31;
    return static_cast<uint32_t>(x ^ (x >> 32));
}
}  // namespace

uint32_t random_device_bits() {
    std::random_device rd;   // both making it and reading it may throw (std::system_error, or the platform's own)
    return static_cast<uint32_t>(rd());
}

uint32_t draw_seed(const SeedSource &source) {
    uint32_t bits = 0;
    try {
        bits = source();
    } catch (...) {   // whatever it throws: it must never leave sk_tts_synth, an extern "C" function
        bits = fallback_bits();
    }
    return 1u + bits % 0x7fffffffu;   // 1 to 2^31-1
}

RequestSeed request_seed(const char *setting, const std::function<uint32_t()> &draw) {
    RequestSeed out;
    const SeedSetting s = seed_setting(setting);
    if (!s.error.empty()) {
        out.error = s.error;
        return out;
    }
    out.fixed_seed = s.seed;
    if (!s.seed) out.random_seed = draw();   // a fixed seed is never drawn
    return out;
}

// audio.cpp v0.9.9, where each session reads `seed` when the request names none (the rest use a fixed default; seeds() in
// test_tts_request.cpp lists them).
bool draws_own_seed(const FamilyInfo &f) {
    static constexpr const char *kOwnSeed[] = {
        "moss_tts_nano",     // moss/moss_tts_nano/session.cpp:94-95, random_u32_seed()
        "qwen3_tts",         // qwen3_tts/session.cpp:118-119, random_u32_seed()
        "omnivoice",         // session.cpp:118-119 leaves it unset: the session RNG goes on, seeded from std::random_device (generator.cpp:1898)
        "pocket_tts",        // pocket_tts/session.cpp:164-165, random_u32_seed() at each prepare, which sk_tts_synth runs per request
        "gradium_phonon",    // the pocket_tts session (gradium_phonon.cpp:279-292)
        "pocket_tts_small",  // pocket_tts_small/session.cpp:156-157, random_u32_seed()
        "irodori_tts",       // irodori_tts/session.cpp:221-225, random_u32_seed()
        "index_tts2",        // index_tts2/request.cpp:183-186, random_u32_seed()
        "zonos3",            // community zonos3/session.cpp:263, random_u32_seed()
        "audio8_tts",        // community audio8_tts/session.cpp:142, random_u32_seed()
        "lfm3_audio",        // community lfm3_audio/session.cpp:195, random_u64_seed()
        "lfm2_audio",        // community lfm2_audio/session.cpp:626, 908, random_u64_seed()
        "chatterbox",        // chatterbox/session.cpp:65-66, random_u32_seed() at each prepare (run reuses it, :538-540)
        "kitten_tts2",       // community kitten_tts2/session.cpp:201-205, random_u64_seed() & 0x7fffffff
        "kokoro_tts",        // kokoro_tts/session.cpp:656, random_u64_seed()
        "miotts",            // miotts/session.cpp:193-194, random_u32_seed()
        "voxmel_tts",        // voxmel_tts/session.cpp:57, random_u64_seed()
        "neutts",            // neutts/session.cpp:95, random_u64_seed()
        "kitten_tts",        // community kitten_tts/session.cpp:267, random_u64_seed()
        "soprano_tts",       // community soprano_tts/session.cpp:68-74, random_u64_seed()
        "sopro_tts",         // community sopro_tts/session.cpp:257-263, random_u64_seed()
        "fish_audio",        // fish_audio/session.cpp:165, random_u32_seed() (B4 cross-family table)
        "voxtral_tts",       // voxtral_tts/session.cpp:113, random_u64_seed()
        "irodori_tts_v5",    // irodori_tts_v5/session.cpp:506, random_u32_seed()
        "reverb",            // community reverb/session.cpp, random_u64_seed() & 0x7fffffff
        "chotu_tts",         // it has no seed: the model draws nothing at random
        // batch 5's libra_tts (0), kale_tts (0), gigaedge_tts and longcat_audiodit2 (1024) use a fixed seed too.
        // outetts (4099 or 42 with a clip, community outetts/session.cpp:221-224), breeze_tts (0, its spec default) and
        // zipvoice (666) would use a fixed seed: they get the caller's draw.
    };
    for (const char *own : kOwnSeed)
        if (f.engine_family == std::string_view(own)) return true;
    return false;
}

namespace {
// How long a text may take to say, in hundredths of a second: 5 s, 60 per ideograph / kana / hangul / digit, 15 per other
// code point or invalid byte (about twice the measured speaking rates). A digit is read as a word or more ("1-800" is "one
// eight hundred"), so at 15 a digit-dense sentence got less than twice its reading ("Call 1-800-555-0199 or 1-888-555-0123
// before 12/31/2025": 13.3 s).
int64_t speech_bound_hundredths(std::string_view text) {
    int64_t hundredths = 500;
    for (size_t i = 0; i < text.size();) {
        const CodePoint cp = code_point_at(text, i);
        i += cp.n;   // an invalid byte: one byte, 15
        hundredths += cp.valid && (cjk_like(cp.c) || digit(cp.c)) ? 60 : 15;
    }
    return hundredths;
}
}  // namespace

// Task 16: unset, audio.cpp's `max_tokens` is the checkpoint's generation_config value (8192 frames = 655 s for the
// Qwen3-TTS Base GGUFs; 2048 when absent: qwen3_tts/assets.cpp:115-117), and a freshly loaded 0.6B with the session's
// clip ran away on a 17-character sentence (106-313 s of audio, never ending, offline and streaming alike). It bounds
// the codec frames of one text chunk (session.cpp:63-68, talker.cpp:2006-2028; 12.5 frames a second, 1920 samples at
// 24 kHz: rknn_speech_decoder.h:27), and the talker emits at most max_tokens - 1 frames. About twice a normal
// reading (the app estimates 3.3 ideographs and 13 other characters a second), and below the engine's last-resort cap
// (streamedAudioCapSeconds), so a runaway ends here as a short normal sentence.
int32_t qwen3_max_tokens(std::string_view text) {
    const int64_t frames = (speech_bound_hundredths(text) + 7) / 8;   // ceil(hundredths / 100 s x 12.5 frames/s)
    return static_cast<int32_t>(std::min<int64_t>(frames, 2048));
}

// Task 6 fix round 1: with the app's longest clip (20 s) OuteTTS speaks slower than audio.cpp's own chunk budget allows
// (max(256, 72 a word, 12 a character) + 128 tokens, plus max(128, a quarter): 512 for a short sentence, 3.4 s of audio;
// community outetts/tokenizer.cpp:117-141, session.cpp:100-104). A chunk that overruns is retried in halves, and a word
// that still overruns fails the request: "Hello from OuteTTS." failed on 4 of 6 seeds with a 20 s clip, on none with a
// 3 s one. `max_tokens` is each chunk's generation limit (session.cpp:202-203, 880-883) and its chunking budget, capped by
// audio.cpp at 4096 (session.cpp:787-789). This bound is above audio.cpp's own estimate of a text (unless it runs to more
// than 54 one-letter words), so audio.cpp splits no chunk it would otherwise keep.
int32_t outetts_max_tokens(std::string_view text) {
    int64_t words = 0;
    bool in_word = false;
    for (size_t i = 0; i < text.size();) {
        const CodePoint cp = code_point_at(text, i);
        i += cp.n;
        if (cp.valid && (cp.c == ' ' || (cp.c >= '\t' && cp.c <= '\r'))) {
            in_word = false;   // the ASCII whitespace audio.cpp splits words on (std::isspace)
        } else if (cp.valid && cjk_like(cp.c)) {
            ++words;           // an ideograph, kana or hangul is a word of its own
            in_word = false;
        } else if (!in_word) {
            ++words;
            in_word = true;
        }
    }
    // 75 DAC frames a second (strides 8 x 5 x 4 x 2 = 320 at 24 kHz, dac.cpp), a c1 and a c2 token each: 150 tokens a
    // second; and each word's text and its nine markers (word_start, features, t, energy, spectral_centroid, pitch, code,
    // word_end, a newline), 16 a word.
    const int64_t tokens = (speech_bound_hundredths(text) * 3 + 1) / 2 + 16 * words;   // ceil(hundredths / 100 s x 150)
    return static_cast<int32_t>(std::min<int64_t>(tokens, 4096));
}

RequestPlan plan_request(const FamilyInfo &f, const RequestInputs &in) {
    RequestPlan p;
    const std::string code = lower(in.language);
    p.text_language = std::string(in.language);

    // --- language ---
    if (f.engine_family == std::string_view("qwen3_tts")) {
        // Ruling R14(s4), revised for native 1.5.1: the talker keys its language table by full names baked into the GGUF,
        // and audio.cpp v0.9.6 now maps the ten ISO codes of kQwen3 to them, so the target language reaches it as its base
        // code ("zh-TW" -> "zh"). Any other language stays "auto", which skips that lookup: another name would throw. With
        // "auto", a clone speaking another language than its clip's took the clip's accent (task #215: mean CER 21 % with
        // "auto", 6 % with the target language).
        const std::string base = base_language(code);
        p.text_language = lookup(TABLE(kQwen3), base) ? base : "auto";
    } else if (is(f, "irodori_tts") || is(f, "irodori_tts_v5")) {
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
    } else if (is(f, "libra_tts") || is(f, "gradium_phonon_40m")) {
        const bool libra = is(f, "libra_tts");
        const std::string base = base_language(code), own = lower(in.load_language);
        if (!(libra ? listed(TABLE(kLibra), base) : listed(TABLE(kPhonon40m), base))) {
            p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + (libra ? spoken(TABLE(kLibra)) : spoken(TABLE(kPhonon40m)));
            return p;
        }
        // A one-language Phonon checkpoint is loaded with its language; the multilingual one with none, and it would read
        // any other language's text as one of its five.
        if (!libra && own.empty() && !listed(TABLE(kPhonon40mMultilingual), base)) {
            p.error = std::string(f.name) + " cannot speak '" + code + "'; the multilingual checkpoint speaks " + spoken(TABLE(kPhonon40mMultilingual));
            return p;
        }
        if (!libra && !own.empty() && base != own) {
            p.error = std::string(f.name) + ": this checkpoint speaks '" + own + "' only";
            return p;
        }
        p.text_language = base;
        if (libra) p.options["language"] = base;
    } else if (is(f, "kitten_tts_mini2") || is(f, "reverb")) {
        const bool kitten = is(f, "kitten_tts_mini2");
        const std::string base = base_language(code);
        if (!(kitten ? lookup(TABLE(kKittenMini2), base) : lookup(TABLE(kReverb), base))) {
            p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + (kitten ? spoken(TABLE(kKittenMini2)) : spoken(TABLE(kReverb)));
            return p;
        }
        p.text_language = base;
        p.options["language"] = base;
    } else if (is(f, "gigaedge_tts")) {
        if (!lookup(TABLE(kRu), base_language(code))) { p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks ru"; return p; }
        p.text_language = "ru";
    } else if (is(f, "longcat_audiodit2")) {
        // It tells the language from the text, and from the clip's transcript on its own (its number and symbol reading takes one
        // for both, which would misread a transcript in the user's language), so none is sent.
        const std::string base = base_language(code);
        if (!lookup(TABLE(kEnZh), base)) { p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + spoken(TABLE(kEnZh)); return p; }
        p.text_language = base;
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
    } else if (is(f, "outetts") || is(f, "fish_audio")) {
        // outetts reads text_input.language only as its forced aligner's fallback, which a clip never reaches here (it
        // always brings reference_language, below; B4§2.1, §2.3). fish_audio never reads one (B4§4.1).
        const bool oute = is(f, "outetts");
        const std::string base = base_language(code);
        if (oute ? !listed(TABLE(kOuteTts), base) : !listed(TABLE(kFish), base)) {
            p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + (oute ? spoken(TABLE(kOuteTts)) : spoken(TABLE(kFish)));
            return p;
        }
        if (oute) p.text_language = base;
    } else if (is(f, "voxtral_tts")) {
        // Never read (B4 cross-family point 1); the language picks the voice when the user has chosen none (below).
        if (!lookup(TABLE(kVoxtral), base_language(code))) {
            p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + spoken(TABLE(kVoxtral));
            return p;
        }
        p.text_language = base_language(code);
    } else if (is(f, "zipvoice") || is(f, "breeze_tts")) {
        // Neither reads the target language (B4§3.1, §10.1). zipvoice's `language` option is an eSpeak voice, not sent: its
        // default en-us serves every English segment, and it finds Chinese from the text itself (B4§10.4, §10.6).
        const bool zip = is(f, "zipvoice");
        if (!(zip ? lookup(TABLE(kEnZh), base_language(code)) : lookup(TABLE(kZhEn), base_language(code)))) {
            p.error = std::string(f.name) + " cannot speak '" + code + "'; it speaks " + (zip ? spoken(TABLE(kEnZh)) : spoken(TABLE(kZhEn)));
            return p;
        }
    }

    // --- voice ---
    p.send_clip = in.has_clone && f.clones;   // a clip for a family that refuses clips is dropped
    if (p.send_clip) {
        if (f.transcript_required && in.ref_text.empty()) {
            p.error = std::string(f.name) + " needs the reference clip's transcript";
            return p;
        }
        if (std::string why = transcript_problem(f, in.ref_text); !why.empty()) {   // zipvoice (B4§10.6)
            p.error = std::move(why);
            return p;
        }
        if (is(f, "cosyvoice3")) {
            // zero_shot aligns the transcript with the clip's speech tokens; without one, cross_lingual
            // uses the clip's speaker only (session.cpp:318-338; facts §3.6).
            p.options["template_name"] = in.ref_text.empty() ? "cross_lingual" : "zero_shot";
        }
        if (!in.ref_text.empty() && f.accepts_reference_text) p.options["reference_text"] = std::string(in.ref_text);
        // OuteTTS's forced aligner splits the transcript by the transcript's own script, never the target language's: a
        // Japanese recording may well voice an English target (B4§2.3; outetts/session.cpp:728-733).
        if (is(f, "outetts")) p.options["reference_language"] = outetts_reference_language(in.ref_text);
    } else if (in.has_preset) {
        if (is(f, "ming3_tts")) {
            // Ming selects a built-in voice by template + voice id and never reads cached_voice_id (facts §1.6).
            p.options["template_name"] = "ip";
            p.options["voice_id"] = std::string(in.preset);
        } else if (is(f, "lfm2_audio_ja")) {
            // The Japanese checkpoint has one voice and throws if any is named, "default" included (tts.cpp:104-107).
        } else if (is(f, "kitten_tts") || is(f, "tiny_voca")) {
            p.cached_voice_id = std::string(in.preset);   // their voices are names in the model (A§1.6, B§1.6)
        } else if (is(f, "gradium_phonon") || is(f, "gradium_phonon_40m") || is(f, "irodori_tts_v5") || is(f, "longcat_audiodit2") || is(f, "pocket_tts_small") || is(f, "inflect_v2") || is(f, "piper_tts") ||
                   is_sanotts(f) || is(f, "soprano_tts") || is(f, "sopro_tts") || is(f, "chatterbox_turbo") || is(f, "outetts") ||
                   is(f, "zipvoice") || is(f, "breeze_tts") || is(f, "fish_audio")) {
            // Dropped: gradium and pocket_tts_small would look for embeddings/<name>.safetensors and throw (B§2.6, §3.6);
            // the rest have one fixed voice or take only a clip (batch 4's four clip families have no presets).
        } else {
            p.cached_voice_id = std::string(in.preset);   // voxtral_tts: whatever the language (its voice carries none)
        }
    }
    if (is(f, "kitten_tts2") && !p.send_clip && p.cached_voice_id.empty()) {
        // No chosen voice: the session's language picks one (a clip, when there is one, takes precedence in Kitten).
        p.cached_voice_id = lookup(TABLE(kKitten), base_language(code));
    }
    // voxtral_tts with no chosen voice: its language's (kVoxtral). A clip never reaches it: it throws on one (B4§6.3).
    if (is(f, "voxtral_tts") && p.cached_voice_id.empty()) p.cached_voice_id = lookup(TABLE(kVoxtral), base_language(code));
    // Qwen3-TTS CustomVoice throws without a speaker: its default one, which speaks every language.
    if (is(f, "qwen3_tts_custom") && p.cached_voice_id.empty()) p.cached_voice_id = static_presets(f).front();
    if ((is(f, "kitten_tts_mini2") || is(f, "reverb")) && !p.send_clip) {
        // A voice speaks one language and starts with its code. One of another language gives way to the session's
        // language: the same person's voice there when Kitten has it, else that language's default.
        const bool kitten = is(f, "kitten_tts_mini2");
        const std::string base = base_language(code), prefix = base + (kitten ? "." : "_");
        std::string &voice = p.cached_voice_id;
        if (voice.rfind(prefix, 0) != 0) {
            const std::string twin = kitten && voice.size() > 3 ? prefix + voice.substr(3) : "";
            const std::vector<std::string> all = static_presets(f);
            voice = !twin.empty() && std::find(all.begin(), all.end(), twin) != all.end()
                        ? twin : std::string(kitten ? lookup(TABLE(kKittenMini2), base) : lookup(TABLE(kReverb), base));
        }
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
        if (is(f, "kitten_tts") || is(f, "kitten_tts_mini2") || is(f, "reverb")) p.options["speed"] = std::to_string(in.speed);
        else if (is(f, "inflect_v2") || is(f, "piper_tts") || is_sanotts(f)) p.options["speed"] = clamped(in.speed, 0.5f, 2.0f);
        else if (is(f, "tiny_voca") || is(f, "kale_tts") || is(f, "gigaedge_tts")) p.options["speed"] = clamped(in.speed, 0.25f, 4.0f);
        // batch 4: zipvoice declares any finite positive speed (B4§10.4; sk_tts_synth refuses <= 0 and NaN). breeze_tts and
        // voxtral_tts are strict and would throw on it; outetts and fish_audio declare none.
        else if (is(f, "zipvoice")) p.options["speed"] = std::to_string(in.speed);
    }
    // MeanFlow is a few-step checkpoint (its card: NFE = 4); the spec's default of 10 applies to every checkpoint (A§5.1).
    if (is(f, "dots_tts_mf")) p.options["num_inference_steps"] = "4";
    // VoxCPM2's streaming path rejects its own retry default (voxcpm2/generator.cpp).
    if (is(f, "voxcpm2") && in.streaming_session) p.options["retry_badcase"] = "false";
    // Qwen3-TTS stops at a length its text allows (both cards, offline and streaming; qwen3_max_tokens).
    if (f.engine_family == std::string_view("qwen3_tts")) p.options["max_tokens"] = std::to_string(qwen3_max_tokens(in.text));
    // OuteTTS speaks a sentence whole with a long clip, on every seed (outetts_max_tokens).
    if (is(f, "outetts")) p.options["max_tokens"] = std::to_string(outetts_max_tokens(in.text));

    // Ruling R7(s4), revised 2026-11-29: no family is forced to greedy decoding. Greedy made Qwen3-TTS run on past its
    // text (the official audio.cpp CLI: 141 characters, 9.9 s sampled, 19.8 s greedy), and qwen3_tts, index_tts2,
    // chatterbox and miotts all sample by default. moss_tts_nano still asks for sampling explicitly (Ruling R23), the
    // value its spec defaults to anyway.
    if (f.accepts_do_sample && f.sample_decode) p.options["do_sample"] = "true";
    // The seed (owner, 2026-12-01): every synthesis draws its own; a fixed one is for measurements and tests, which ask
    // for it (SOKUJI_TTS_SEED) and then get exactly that value, 0 included (the S3Gen families read 0 as "pick a random
    // one": the bench passes them 1). A family that draws its own seed when the request names none gets none; any other
    // would fall back to a fixed default, so it gets the caller's fresh draw.
    if (is(f, "chotu_tts")) return p;   // strict, and it declares no seed
    if (in.fixed_seed) p.options["seed"] = std::to_string(*in.fixed_seed);
    else if (!draws_own_seed(f)) p.options["seed"] = std::to_string(in.random_seed);
    return p;
}

}  // namespace sk::tts
