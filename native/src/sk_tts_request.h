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
    // The sk_tts_options.language the handle was loaded with, lowercased. Only sanoTTS reads it: each of its voices
    // speaks the one language it was loaded as and refuses any other (batch3-facts-a A§4.3).
    std::string_view load_language;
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

// What sk_tts_load adds to the session, decided before any weights load:
// - miotts: its MioCodec, found next to the GGUF it was given (audio.cpp's own fallback looks beside the materialised
//   snapshot in $TMPDIR, which never has it; batch2-facts A§4.9).
// - kitten_tts, inflect_v2, piper_tts, sanotts: <engine_family>.espeak_data_path = <lib_dir>/espeak-ng-data. They read
//   only that option, never AUDIOCPP_ESPEAK_DATA, and build a path from its narrow string (kitten_tts/session.cpp:30-33),
//   so the value is narrow_spelling's. They always get the library's own data, whatever the user set for Kokoro: the
//   folder Kokoro gets by default. eSpeak keeps one process-wide runtime per data path, compared as text, so switching
//   between Kokoro and these families re-initialises it only when the value is the short-name spelling (batch3-facts-a,
//   cross-family eSpeak note, points 4-5 and 7).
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
};
SessionPlan plan_session(const FamilyInfo &f, const SessionInputs &in);

// The espeak_data_path value for the eSpeak data folder `p`; "" when Windows has none. It has two readers:
// - the family's session, which makes std::filesystem::path(value);
// - eSpeak-ng, which audio.cpp hands the UTF-8 spelling of that path's parent and which opens it with the CRT's narrow
//   stat (espeak_phonemizer.cpp:105-107).
// POSIX: p.string(). Windows: p in the ANSI code page (u8string when the process code page is UTF-8). Failing that, the
// 8.3 short name of p's parent followed by p's own name, which audio.cpp requires to be espeak-ng-data. A Windows spelling
// is kept only if std::filesystem::path reads it back as exactly that folder and the parent's UTF-8 spelling back as the
// parent: in practice a UTF-8 code page, or an ASCII parent folder. So it never sends either reader to another folder.
std::string narrow_spelling(const std::filesystem::path &p);

// Kokoro phonemizes through eSpeak-ng and has no option for its data: it reads AUDIOCPP_ESPEAK_DATA on every call
// (g2p_multilingual.cpp:88-100). ensure_espeak_data sets it to <lib_dir>/espeak-ng-data unless the user already set
// it; "" on success, else what is missing. The four other eSpeak families get their data through plan_session.
bool needs_espeak(const FamilyInfo &f);
std::string ensure_espeak_data(const std::filesystem::path &lib_dir);

}  // namespace sk::tts
