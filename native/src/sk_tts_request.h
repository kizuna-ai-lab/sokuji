#pragma once
// What sk_tts sends audio.cpp, per family, decided without a model. Every per-family difference lives
// here: the options a family accepts (six of the batch-1 families reject any option their spec does not
// declare), where its language goes and in which spelling, its templates, how a preset is selected, which
// session task it opens, and which voice inputs it refuses. sk_tts.cpp only applies the plan.
//
// Family names are what the catalog passes to sk_tts_load. Two audio.cpp families ship checkpoints that
// behave differently (m5_tts VoiceClone/CustomVoice, fireredtts3 Base/Instruct), so each checkpoint has its
// own name here and `engine_family` is the audio.cpp registry name both load as.
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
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

struct RequestInputs {
    std::string_view language;       // the caller's code, as sk_tts_synth received it
    bool             has_clone = false;
    std::string_view ref_text;
    bool             has_preset = false;
    std::string_view preset;
    float            speed = 1.0f;
    bool             streaming_session = false;
};

struct RequestPlan {
    std::string                        text_language;   // rt::Transcript language
    std::map<std::string, std::string> options;         // request options
    std::string                        cached_voice_id; // the voice's cached id, when a preset selects one
    bool                               send_clip = false;
    std::string                        error;           // non-empty: refuse with SK_ERR_INVALID_ARGUMENT
};

RequestPlan plan_request(const FamilyInfo &f, const RequestInputs &in);

// The text as the family can take it. supertonic: the low and angle quotation marks its front end lacks („ ‚ « » ‹ ›;
// it maps the curly ones itself) become ASCII quotes, because it throws on any codepoint it has no entry for.
std::string prepare_text(const FamilyInfo &f, std::string_view text);

// Families whose built-in voices are names in the prompt or the request, not files next to the GGUF
// (supertonic's and pocket_tts's are discovered at load and are not listed here). Default voice first.
std::vector<std::string> static_presets(const FamilyInfo &f);

// What sk_tts_load adds to the session, found next to the GGUF it was given: miotts's MioCodec (audio.cpp's own
// fallback looks beside the materialised snapshot in $TMPDIR, which never has it; batch2-facts A§4.9).
struct SessionPlan {
    std::map<std::string, std::string> options;   // session options
    std::string                        error;     // non-empty: refuse with SK_ERR_INVALID_ARGUMENT
};
SessionPlan plan_session(const FamilyInfo &f, const std::filesystem::path &model_file);

// The eSpeak-ng data folder a family hands audio.cpp, found from the library's own <lib_dir>/espeak-ng-data. Two readers
// must reach it:
// - audio.cpp, which requires a folder named espeak-ng-data holding phontab (espeak_phonemizer.cpp:159-164);
// - eSpeak-ng, which audio.cpp hands the UTF-8 spelling of that folder's PARENT (espeak_phonemizer.cpp:105-107) and which
//   opens it with the CRT's narrow stat (speech.c:247-259, common.c:43-48). Windows reads those bytes in the process's code
//   page, so outside a UTF-8 code page a non-ASCII parent (C:\Users\Jürgen\...) names another folder, and eSpeak-ng then
//   fails or falls back to ESPEAK_DATA_PATH, the registry or a system install.
// The first of these that both readers reach:
// - BesideLibrary: <lib_dir>/espeak-ng-data as it is (POSIX always; Windows with an ASCII lib_dir or a UTF-8 code page).
// - ShortName: lib_dir's 8.3 short name followed by espeak-ng-data. Only lib_dir is shortened: audio.cpp refuses any other
//   folder name.
// - Copy: <copy_root>/Sokuji-<user>/espeak-<stamp>/espeak-ng-data, copy_root being %ProgramData% and <user> this user's
//   SID (ASCII), so each user's copy lives in a folder of its own. Every user may make folders in %ProgramData%, so one is
//   used only if this user controls it (`distrust`): Sokuji-<user> must not be a reparse point (a junction or symbolic
//   link), must be owned by this user and must let no one else write in it, delete or rename what is in it, or change its
//   permissions. It is made with a protected DACL (`make_private`: full control for this user, SYSTEM and Administrators,
//   nothing inherited). One that fails the check (squatted by another account, say) is left alone for Sokuji-<user>-2 ...
//   -9; if all fail the load is refused, naming the folder and why. The folders below it that are used must not be
//   reparse points and must be owned by this user, SYSTEM, Administrators or TrustedInstaller. The stamp
//   (espeak_data_stamp) only tells versions apart, so a newer app's data gets its own folder: a copy is reused only if its
//   files match the library's byte for byte, and one that does not is replaced. It is copied into a temporary sibling and
//   renamed into place, so the final name only ever holds a whole copy, and processes racing each other all end up with
//   the one whole copy.
// Else the error names lib_dir. `platform` is this machine's (this_platform()); tests give their own.
enum class EspeakWay { UserSetting, BesideLibrary, ShortName, Copy };   // UserSetting: ensure_espeak_data only
struct EspeakPlatform {
    std::function<bool(const std::filesystem::path &data)> opens;   // eSpeak-ng opens the espeak-ng-data folder `data`
    std::function<std::filesystem::path(const std::filesystem::path &dir)> short_name;   // dir's 8.3 spelling, else dir
    std::filesystem::path copy_root;                                 // where the user's folder goes; empty: no copy
    std::string user;                                                // this user's SID; empty: no copy
    // Why the folder `dir` is not safe to use, "" when it is (above); `own`: the user's folder's stricter check.
    std::function<std::string(const std::filesystem::path &dir, const std::string &user, bool own)> distrust;
    // Makes the folder `dir` this user's alone; false when it cannot (ec says why; an existing `dir` is no error).
    std::function<bool(const std::filesystem::path &dir, const std::string &user, std::error_code &ec)> make_private;
};
EspeakPlatform this_platform();
struct EspeakReach {
    std::filesystem::path folder;                 // the espeak-ng-data folder; empty with an error or a user setting
    EspeakWay             way = EspeakWay::BesideLibrary;
    std::string           error;                  // non-empty: refuse with SK_ERR_INVALID_ARGUMENT (paths in UTF-8)
};
EspeakReach reach_espeak_data(std::string_view family, const std::filesystem::path &lib_dir,
                              const EspeakPlatform &platform = this_platform());
const char *describe(EspeakWay way);
// The stamp in a copy's folder name: FNV-1a 64 over every file's relative path, bytes and size. Not collision-resistant
// and not a check of anything; it only tells versions of the data apart.
std::string espeak_data_stamp(const std::filesystem::path &data);

// Kokoro phonemizes through eSpeak-ng and has no option for its data: it reads AUDIOCPP_ESPEAK_DATA on every call, as
// UTF-8 (u8path, g2p_multilingual.cpp:88-100). ensure_espeak_data sets it to reach_espeak_data's folder in UTF-8 unless
// the user already set it (way UserSetting, nothing checked).
bool needs_espeak(const FamilyInfo &f);
EspeakReach ensure_espeak_data(const std::filesystem::path &lib_dir, const EspeakPlatform &platform = this_platform());

}  // namespace sk::tts
