#pragma once
// sk_tts_synth's two ways of running one request on a handle's session, offline and streaming, apart from the handle so a
// test can run them on a session of its own (tests/test_tts_synth.cpp). sk_tts.cpp holds the handle's lock around them
// and sets the outcome's error. Neither throws: everything audio.cpp throws becomes the outcome.
#include "sokuji_native.h"
#include "engine/framework/runtime/session.h"

#include <string>

namespace sk::tts {

// One request's status, and what sk_last_error() then reads when it is not SK_OK.
struct SynthOutcome {
    sk_status   status = SK_OK;
    std::string error;
};

// audio.cpp has no status codes (report §5): every failure is a std::exception whose message is the only signal.
// Classified by substring: "does not exist" is our own path-resolution failure (package.cpp), SK_ERR_NOT_FOUND; "unknown
// ... session option" / "unsupported speaker" / "reference_text" are the families' own request-validation throws, caller
// errors (SK_ERR_INVALID_ARGUMENT); everything else (model parse failures, backend/compute errors) is SK_ERR_BACKEND.
sk_status classify_failure(const std::string &what);

// An offline request: prepare, run, and the whole result handed to cb once. No audio at all is SK_ERR_BACKEND ("no audio
// produced"); cb returning false discards the finished result (SK_ERR_CANCELLED; Ruling R8(s4)).
SynthOutcome synth_offline(engine::runtime::IOfflineVoiceTaskSession &session, const engine::runtime::TaskRequest &request,
                           sk_audio_cb cb, void *user);

// A streaming request (streaming design §5.1): each chunk handed to cb as the family makes it; cb returning false cancels
// before the next one (SK_ERR_CANCELLED). No audio at all is SK_ERR_BACKEND ("no audio produced"), as offline. The
// session is left reset with no sink whatever happened.
SynthOutcome synth_streaming(engine::runtime::IStreamingVoiceTaskSession &session, const engine::runtime::TaskRequest &request,
                             sk_audio_cb cb, void *user);

}  // namespace sk::tts
