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
    // A streamed synth cancelled by a false callback stops forwarding without throwing, lets the generation finish
    // and returns SK_ERR_CANCELLED (sk_tts.cpp synth_streaming), for a family whose interrupted generation leaves the
    // next synth different from an uncancelled one and Sokuji cannot clear what it leaves (Task 16 step 4). neutts:
    // its NeuCodec decoder keeps what it built for the last window length (audio.cpp fsq_audio_codec_runtime.cpp
    // decode_head/decode_audio), a reuse is up to 1e-6 off a fresh build, and an unfinished synth leaves the first
    // window's for the next synth, whose first window then reuses it instead of building afresh.
    bool        drain_on_cancel = false;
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

// Kokoro phonemizes through eSpeak-ng and has no option for its data: it reads AUDIOCPP_ESPEAK_DATA on every call
// (g2p_multilingual.cpp:88-100). ensure_espeak_data sets it to <lib_dir>/espeak-ng-data unless the user already set
// it; "" on success, else what is missing.
bool needs_espeak(const FamilyInfo &f);
std::string ensure_espeak_data(const std::filesystem::path &lib_dir);

}  // namespace sk::tts
