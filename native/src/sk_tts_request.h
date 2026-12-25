#pragma once
// What sk_tts sends audio.cpp, per family, decided without a model. Every per-family difference lives
// here: the options a family accepts (six of the batch-1 families reject any option their spec does not
// declare), where its language goes and in which spelling, its templates, how a preset is selected, which
// session task it opens, and which voice inputs it refuses. sk_tts.cpp only applies the plan.
//
// Family names are what the catalog passes to sk_tts_load. Two audio.cpp families ship checkpoints that
// behave differently (m5_tts VoiceClone/CustomVoice, fireredtts3 Base/Instruct), so each checkpoint has its
// own name here and `engine_family` is the audio.cpp registry name both load as.
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace sk::tts {

enum class Task { Tts, VoiceCloning };

struct FamilyInfo {
    const char *name;            // the sk_tts_load family string
    const char *engine_family;   // audio.cpp's registry name
    Task        task;
    bool        streaming;
    bool        clones;
    bool        transcript_required;
    int32_t     default_rate;
    // moss_tts_nano only (Ruling R23): sample the two-logit stop decision instead of argmax.
    bool        sample_decode;
    // A strict-options family runs runtime::validate_spec_backed_request_options and throws for any
    // key its model_specs/<family>.json does not declare. None of the batch-1 strict families declares
    // `do_sample`; irodori_tts, zonos3 and lfm3_audio do not declare `reference_text` either.
    // do_sample is only ever sent as "true" for sample_decode (moss_tts_nano); no family is forced to greedy.
    bool        accepts_do_sample;
    bool        accepts_reference_text;
    // The family cannot speak without a reference clip (cosyvoice3, m5 VoiceClone, both fireredtts3
    // checkpoints): a synth without one is refused here as a caller error instead of a backend throw.
    bool        voice_required;
};

const FamilyInfo *find_family(std::string_view name);
std::string valid_family_names();   // "a | b | c", for sk_tts_load's unknown-family error

// sk_tts_options.mode (ABI 3): 0 the family's default (FamilyInfo::streaming), 1 offline, 2 streaming. A non-empty
// error is a caller error (SK_ERR_INVALID_ARGUMENT): 2 on a family without streaming, or any other value.
struct ModeChoice { bool streaming = false; std::string error; };
ModeChoice choose_mode(const FamilyInfo &f, int32_t mode);

struct RequestInputs {
    std::string_view language;       // the caller's code, as sk_tts_synth received it
    bool             has_clone = false;
    std::string_view ref_text;
    bool             has_preset = false;
    std::string_view preset;
    // The sk_tts_options.language the handle was loaded with, lowercased. Only sanoTTS reads it: each of its voices
    // speaks the one language it was loaded as and refuses any other (batch3-facts-a A§4.3).
    std::string_view load_language;
    float            speed = 1.0f;
    bool             streaming_session = false;
    std::string_view text;           // what will be spoken (UTF-8), as sk_tts_synth received it
    // The seed (owner, 2026-12-01): every synthesis draws its own unless the process fixes one for measurements and tests.
    // fixed_seed (SOKUJI_TTS_SEED, seed_setting) goes to every family as it is, 0 included. Without it, a family that picks
    // a random seed of its own when a request names none gets none (draws_own_seed); any other family gets random_seed,
    // the caller's fresh draw for this request (sk_tts_synth: 1 to 2^31-1, inside every family's range and never 0).
    std::optional<uint32_t> fixed_seed;
    uint32_t         random_seed = 0;
};

struct RequestPlan {
    std::string                        text_language;   // rt::Transcript language
    std::map<std::string, std::string> options;         // request options
    std::string                        cached_voice_id; // the voice's cached id, when a preset selects one
    bool                               send_clip = false;
    std::string                        error;           // non-empty: refuse with SK_ERR_INVALID_ARGUMENT
};

RequestPlan plan_request(const FamilyInfo &f, const RequestInputs &in);

// The language OuteTTS's forced aligner splits a clip's transcript by (batch4-facts B4§2.3): "chinese" when the transcript
// holds a CJK ideograph (the aligner's own ranges, qwen3_forced_aligner/processor.cpp:58-66) and no kana, else "en". Never
// the target language: a clip is often in the user's language, not the listener's. "en" splits on spaces and already
// splits ideographs out one by one (processor.cpp:96-140), so it serves Japanese and Korean as the aligner's own fallback
// does for this GGUF (it has no nagisa or Korean assets), without its warning; "chinese" is its Chinese path.
std::string outetts_reference_language(std::string_view transcript);
// Why a clip's transcript cannot serve the family, "" when it can. zipvoice: its Emilia front end reads Han characters
// (U+4E00-U+9FA5) and ASCII letters and drops any other letter (B4§10.6; emilia_tokenizer.cpp:49-56, 173-189, 272), so a
// transcript with one (a letter by its Unicode category, the letterlike symbols' Ω and Å among them) is refused, naming
// its first such character; so is one that is not UTF-8, naming its first invalid byte, and one with neither a Han
// character nor an ASCII letter (digits, punctuation, symbols), which the front end drops whole. Every other family: ""
// (an empty transcript is transcript_required's check, not this one).
std::string transcript_problem(const FamilyInfo &f, std::string_view transcript);

// The environment variable that fixes every synthesis's seed, for measurements and tests only (native/README.md).
inline constexpr const char *kSeedVariable = "SOKUJI_TTS_SEED";
// Its value: NULL or empty is unset (every synthesis draws its own seed); a plain decimal 0 to 4294967295 is that seed;
// anything else is an error naming the variable (a test that means to fix the seed must not run with a random one).
struct SeedSetting { std::optional<uint32_t> seed; std::string error; };
SeedSetting seed_setting(const char *value);
// Whether the family's audio.cpp session picks a random seed of its own when a request names none (v0.9.9).
bool draws_own_seed(const FamilyInfo &f);
// Where a fresh seed's bits come from: random_device_bits in sk_tts_synth, a stand-in in tests.
using SeedSource = std::function<uint32_t()>;
// 32 bits from a std::random_device made for this draw. It throws where the platform has no entropy device it can use.
uint32_t random_device_bits();
// One synthesis's fresh seed (RequestInputs::random_seed), 1 to 2^31-1, inside every family's seed range and never 0:
// `source`'s bits folded into that range, or, when the source throws, bits mixed from the clocks, an address and a
// counter. It never throws: an exception leaving sk_tts_synth, an extern "C" function, would end the process.
uint32_t draw_seed(const SeedSource &source);
// The seed inputs of one request, from SOKUJI_TTS_SEED's value (seed_setting): the seed it fixes, with no draw at all
// (random_seed stays 0), or else one fresh draw (draw()). A non-empty error refuses the request
// (SK_ERR_INVALID_ARGUMENT), with no draw.
struct RequestSeed { std::optional<uint32_t> fixed_seed; uint32_t random_seed = 0; std::string error; };
RequestSeed request_seed(const char *setting, const std::function<uint32_t()> &draw);

// Qwen3-TTS's length bound for a text, in codec frames (audio.cpp's `max_tokens`, 80 ms each): 5 s, plus 0.6 s per CJK
// ideograph, kana, hangul or digit (ASCII 0-9, full-width U+FF10-U+FF19) and 0.15 s per other code point (an invalid
// UTF-8 byte counts as one), at most 2048.
int32_t qwen3_max_tokens(std::string_view text);
// OuteTTS's generation limit for a text, in tokens (audio.cpp's `max_tokens`, each chunk's limit): the same speech bound
// as qwen3_max_tokens's at 150 tokens a second (75 DAC frames of two codebook tokens), plus 16 a word for its text and
// markers (whitespace-separated, an ideograph, kana or hangul a word of its own), at most 4096, audio.cpp's largest
// chunk budget. With the app's longest clip (20 s) audio.cpp's own 512 for a short sentence failed it on most seeds.
int32_t outetts_max_tokens(std::string_view text);

// The text as the family can take it. supertonic: the low and angle quotation marks its front end lacks („ ‚ « » ‹ ›;
// it maps the curly ones itself) become ASCII quotes, because it throws on any codepoint it has no entry for.
std::string prepare_text(const FamilyInfo &f, std::string_view text);

// Families whose built-in voices are names in the prompt or the request, not files next to the GGUF
// (supertonic's and pocket_tts's are discovered at load and are not listed here). Default voice first.
std::vector<std::string> static_presets(const FamilyInfo &f);

// What sk_tts_load adds to the session, decided before any weights load:
// - miotts: its MioCodec, found next to the GGUF it was given (audio.cpp's own fallback looks beside the materialised
//   snapshot in $TMPDIR, which never has it; batch2-facts A§4.9).
// - kitten_tts (Mini 2 too), kale_tts, inflect_v2, piper_tts, sanotts, zipvoice: <engine_family>.espeak_data_path = the eSpeak-ng data folder
//   reach_espeak_data (below) chooses for <lib_dir>, the one Kokoro gets: <lib_dir>/espeak-ng-data as it is, by lib_dir's
//   8.3 short name, or this user's private copy under %ProgramData%, in UTF-8; when it refuses, the load is refused with
//   its error, naming the folder. The folder is found once per process for every family, Kokoro included
//   (EspeakPlatform::memo); `note` names a short name or a copy, as Kokoro's warning does (espeak_note), on the first
//   load of the process that uses it (EspeakMemo::noted), and is empty on every later one. These families read only that option, never AUDIOCPP_ESPEAK_DATA, so
//   they always get the library's own data, whatever the user set for Kokoro. They build a path from its narrow string (kitten_tts/session.cpp:30-33), which Windows reads in
//   its code page; every folder reach_espeak_data chooses reads back so (an ASCII spelling, or a UTF-8 code page), which
//   is checked all the same. audio.cpp keeps one process-wide eSpeak-ng runtime and re-opens it whenever the data path
//   changes (espeak_phonemizer.cpp:171-180); Kokoro and these families get the same folder, so switching between them
//   does not re-open it, unless the user set AUDIOCPP_ESPEAK_DATA (batch3-facts-a, cross-family eSpeak note, points 4-5
//   and 7).
// - sanotts: each voice speaks only the language it was trained for, so sk_tts_options.language must name it (A§4.3).
// - sopro_tts: voice_cache_slots=1, so a session's clip is encoded once, not on every synth (A§6.7).
// Every other family gets an empty plan.
struct SessionInputs {
    std::filesystem::path model_file;   // what sk_tts_load was given: a GGUF or its directory
    std::filesystem::path lib_dir;      // sk::own_directory_path(): espeak-ng-data/ sits here
    std::string           language;     // sk_tts_options.language ("" when NULL)
};
struct SessionPlan {
    std::map<std::string, std::string> options;   // session options
    std::string                        error;     // non-empty: refuse with SK_ERR_INVALID_ARGUMENT
    std::string                        note;      // non-empty: sk_tts_load logs it as a warning
};
struct EspeakPlatform;
// `espeak` is the platform reach_espeak_data is given; nullptr: this process's (this_process(), made only for those four
// families).
SessionPlan plan_session(const FamilyInfo &f, const SessionInputs &in, const EspeakPlatform *espeak = nullptr);

// The eSpeak-ng data folder a family hands audio.cpp, found from the library's own <lib_dir>/espeak-ng-data. Two readers
// must reach it:
// - audio.cpp, which requires a folder named espeak-ng-data holding phontab (espeak_phonemizer.cpp:159-164);
// - eSpeak-ng, which audio.cpp hands the UTF-8 spelling of that folder's PARENT (espeak_phonemizer.cpp:105-107) and which
//   opens it with the CRT's narrow stat (speech.c:247-259, common.c:43-48) and lists its voices with FindFirstFileA
//   (voices.c:1188-1215). Windows reads those bytes in a code page (the stat: the CRT locale's when it is UTF-8, else the
//   file APIs'; FindFirstFileA: always the file APIs'), so unless that is UTF-8 a non-ASCII parent (C:\Users\Jürgen\...)
//   names another folder, and eSpeak-ng then fails, finds no voice, or falls back to ESPEAK_DATA_PATH, the registry or a
//   system install. eSpeak-ng also copies <that parent>/espeak-ng-data into a fixed buffer (espeak_path_fits), so a path
//   too long for it is not used either.
// The first of these that both readers reach:
// - BesideLibrary: <lib_dir>/espeak-ng-data as it is (POSIX whenever it fits eSpeak-ng's buffer, else the load is refused,
//   naming the folder as too long for eSpeak-ng; Windows with an ASCII lib_dir, or when both code pages read its UTF-8
//   back, and it fits).
// - ShortName: lib_dir's 8.3 short name followed by espeak-ng-data. Only lib_dir is shortened: audio.cpp refuses any other
//   folder name.
// - Copy: <copy_root>/Sokuji-<user>/espeak-<stamp>/espeak-ng-data, copy_root being %ProgramData% and <user> this user's
//   SID (ASCII), so each user's copy lives in a folder of its own. Every user may make folders in %ProgramData%, so one is
//   used only if this user controls it: Sokuji-<user> must not be a reparse point (a junction or symbolic link), must be
//   owned by this user and must let no one else write in it, delete or rename what is in it, or change its permissions
//   (acl_distrust). It is made with a protected DACL (`make_private`: full control for this user, SYSTEM and
//   Administrators, nothing inherited), and checked on a hold (`pin`) kept for the rest of the process, so it cannot be
//   renamed away and replaced after its check, even where %ProgramData%'s DACL would let another account do that. One that
//   fails (squatted by another account, say) is left alone for Sokuji-<user>-2 ... -9; if all fail the load is refused,
//   naming the folder and why. The folders below it that are used must pass the same check, except that they may also be
//   owned by SYSTEM, Administrators or TrustedInstaller. The stamp (espeak_data_stamp) only tells versions apart, so a
//   newer app's data gets its own folder: a copy is reused only if its files match the library's byte for byte, and one
//   whose bytes differ is replaced; one that cannot be read (a read error that lasts) is never deleted, and the load is
//   refused. It is copied into a temporary sibling and renamed into place, so the final name only ever holds a whole copy,
//   and processes racing each other all end up with the one whole copy.
// Else the error names lib_dir, and says when its path is too long for eSpeak-ng. `platform` is this machine's
// (this_platform()); tests give their own.
enum class EspeakWay { UserSetting, BesideLibrary, ShortName, Copy };   // UserSetting: ensure_espeak_data only
struct EspeakMemo;
struct EspeakPlatform {
    // eSpeak-ng's readers decode the espeak-ng-data folder `data`'s spelling as that folder (the code page; its length is
    // path_home's, which is checked first wherever opens is asked: as it is, by its short name, the copy).
    std::function<bool(const std::filesystem::path &data)> opens;
    // The size eSpeak-ng's path buffer has here (espeak_path_home): a folder whose <parent>/espeak-ng-data does not fit in
    // it with its NUL (espeak_path_fits) is not opened, so it takes the next way, and on POSIX, which has no other, the load
    // is refused as too long for eSpeak-ng. 0: no limit (a modelled platform about something else).
    std::size_t path_home = 0;
    std::function<std::filesystem::path(const std::filesystem::path &dir)> short_name;   // dir's 8.3 spelling, else dir
    std::filesystem::path copy_root;                                 // where the user's folder goes; empty: no copy
    std::string user;                                                // this user's SID; empty: no copy
    // Why the folder `dir` is not safe to use, "" when it is (acl_distrust); `own`: the user's folder itself.
    std::function<std::string(const std::filesystem::path &dir, const std::string &user, bool own)> distrust;
    // Makes the folder `dir` this user's alone; false when it cannot (ec says why; an existing `dir` is no error).
    std::function<bool(const std::filesystem::path &dir, const std::string &user, std::error_code &ec)> make_private;
    // Holds the user's folder `dir` for the rest of the process, so no one can rename or delete it whatever its parent's
    // permissions let them do, and runs distrust(dir, user, true)'s check on that very hold: "" once held, else why not
    // (and then it is not held). A folder held before is checked again on the same hold, and never let go: eSpeak-ng may
    // open files below it at any time. Empty: no copy.
    std::function<std::string(const std::filesystem::path &dir, const std::string &user)> pin;
    // Sets AUDIOCPP_ESPEAK_DATA to `utf8` where audio.cpp's getenv reads it; false when the C runtime refuses.
    std::function<bool(const std::string &utf8)> set_variable;
    // The folders found so far, by library folder: reach_espeak_data returns one found before as it was found (remembered),
    // asking none of the hooks above again, except that a private copy (the Copy way) is checked again first as the copy
    // path checks one it finds in place (still there, this user's, the library's bytes: distrust and about 54 MB read),
    // and one that fails that is looked up again, which repairs it. It remembers only a folder it reached, never a
    // refusal, so a later load looks again (after the user fixes the folder, say). One per process (this_process()), so
    // Kokoro and the four option families get the one folder, looked up once, and its warning once (EspeakMemo::noted).
    // nullptr: looked up afresh every time (this_platform(), and the tests' own platforms).
    std::shared_ptr<EspeakMemo> memo;
};
// This machine's hooks, no memo.
EspeakPlatform this_platform();
// What sk_tts_load uses: this_platform() with the one memo of this process.
EspeakPlatform this_process();
// eSpeak-ng's path buffer. audio.cpp hands eSpeak-ng the UTF-8 spelling of the espeak-ng-data folder's parent
// (espeak_phonemizer.cpp:105-107, after absolute() and lexically_normal(), :121-123); eSpeak-ng copies it with
// "/espeak-ng-data" appended into char path_home[N_PATH_HOME] (snprintf, speech.c:247-259) and builds every file name it
// opens from that (buffers of sizeof(path_home) plus a margin: voices.c, dictionary.c, synthdata.c, langopts.c). A longer
// path is cut short, and eSpeak-ng then looks elsewhere ($ESPEAK_DATA_PATH, the Windows registry, $HOME/espeak-ng-data,
// its build's install prefix: speech.c:306-338): its load fails, or it reads another version's data. eSpeak-ng's own size
// is 160 bytes on POSIX and 230 on Windows (speech.h:59-73); the static eSpeak-ng linked in here is built with
// kEspeakPathHome instead (SOKUJI_ESPEAK_PATH_HOME in native/cmake/upstreams.cmake, which hands the one number both to
// that build, through patches/audio.cpp.json, and to this library as SK_ESPEAK_PATH_HOME).
extern const std::size_t kEspeakPathHome;
// The path_home a folder must fit in on a system whose paths stop at `path_max` bytes with their NUL (Windows' narrow file
// calls, which eSpeak-ng uses: MAX_PATH, 260, unless long paths are enabled; POSIX: PATH_MAX, 4096 on Linux, 1024 on
// macOS): kEspeakPathHome, or less where eSpeak-ng could not open the files below a folder that long. 32 bytes are left
// for those: the longest, /lang/sit/yue-Latn-jyutping, is 27.
std::size_t espeak_path_home(std::size_t path_max);
// <data's parent in UTF-8>/espeak-ng-data, as eSpeak-ng gets it, fits in char path_home[path_home] with its NUL;
// path_home 0: any length does.
bool espeak_path_fits(const std::filesystem::path &data, std::size_t path_home);
// One entry of a folder's DACL as distrust reads it, in Windows' own values (winnt.h), so that the verdict below is the same
// code on every platform: the ACE's type (0 allows, 1 denies, any other kind is not read) and flags (0x08: inherit-only),
// and for an allowing entry its access mask and SID.
struct AccessEntry {
    uint8_t     type = 0;
    uint8_t     flags = 0;
    uint32_t    mask = 0;
    std::string sid;
};
// distrust's verdict on a folder owned by `owner`, with the DACL `dacl` (nullptr: none, so anyone may do anything): why it
// is not safe to use, "" when it is. `own`: the user's folder, which must be owned by `user` itself; a folder below it may
// also be owned by SYSTEM, Administrators (an elevated process makes them so) or TrustedInstaller.
std::string acl_distrust(const std::string &owner, const std::vector<AccessEntry> *dacl, const std::string &user, bool own);
struct EspeakReach {
    std::filesystem::path folder;                 // the espeak-ng-data folder; empty with an error or a user setting
    EspeakWay             way = EspeakWay::BesideLibrary;
    std::string           error;                  // non-empty: refuse with SK_ERR_INVALID_ARGUMENT (paths in UTF-8)
    bool                  remembered = false;     // found by an earlier load (EspeakPlatform::memo)
    // An earlier load of this process already gave this folder's warning (espeak_note then gives none). Set by
    // ensure_espeak_data and plan_session once their load uses the folder, which is when the warning is due: not by the
    // lookup, as a load refused after it (AUDIOCPP_ESPEAK_DATA cannot be set, say) gives no warning.
    bool                  noted = false;
};
struct EspeakMemo {
    std::mutex mutex;   // held while a folder is looked up, so loads racing each other look it up once
    std::map<std::filesystem::path, EspeakReach> found;   // by library folder; only folders reached
    std::set<std::filesystem::path> noted;                // by library folder: those whose warning a load gave
    std::string variable;   // the AUDIOCPP_ESPEAK_DATA value ensure_espeak_data last set; "" before it set one
};
EspeakReach reach_espeak_data(std::string_view family, const std::filesystem::path &lib_dir,
                              const EspeakPlatform &platform = this_platform());
const char *describe(EspeakWay way);
// What a load that reads the data from elsewhere than beside the library logs as a warning (ShortName, Copy; Windows only):
// "<family> reads its eSpeak-ng data as <folder> (<way>): eSpeak-ng opens folders in this system's code page", which
// ci/build.ps1 looks for. "" for any other way, for an error, and for a folder whose warning an earlier load gave (noted),
// so the warning comes once per process, with the first load that uses the folder.
std::string espeak_note(std::string_view family, const EspeakReach &r);
// The stamp in a copy's folder name: FNV-1a 64 over every file's relative path, bytes and size. Not collision-resistant
// and not a check of anything; it only tells versions of the data apart.
std::string espeak_data_stamp(const std::filesystem::path &data);

// Kokoro and Chotu phonemize through eSpeak-ng and have no option for its data: it reads AUDIOCPP_ESPEAK_DATA on every call, as
// UTF-8 (u8path, g2p_multilingual.cpp:88-100). ensure_espeak_data sets it to reach_espeak_data's folder in UTF-8
// (platform.set_variable; the load is refused if that fails) unless the user already set it (way UserSetting, nothing
// checked). The variable stays set for the rest of the process, so a value an earlier load set (the memo's `variable`) is
// not the user's: that load's folder is reached again as any later load reaches it (remembered; a copy checked, and
// repaired). The variable is written only when its value changes: audio.cpp reads it on every Kokoro synthesis, and
// Windows frees the old string when it is set. The four other eSpeak families get their data through plan_session;
// this_process()'s memo gives Kokoro the folder they found, and them the one Kokoro found.
bool needs_espeak(const FamilyInfo &f);
EspeakReach ensure_espeak_data(const std::filesystem::path &lib_dir, const EspeakPlatform &platform = this_process());

}  // namespace sk::tts
