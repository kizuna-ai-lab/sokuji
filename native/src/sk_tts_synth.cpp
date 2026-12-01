#include "sk_tts_synth.h"

#include <exception>
#include <string>

namespace rt = engine::runtime;

namespace sk::tts {

sk_status classify_failure(const std::string &what) {
    if (what.find("does not exist") != std::string::npos) return SK_ERR_NOT_FOUND;
    const bool caller_error =
        (what.find("unknown") != std::string::npos &&
         (what.find("session option") != std::string::npos || what.find("request option") != std::string::npos)) ||
        what.find("unsupported speaker") != std::string::npos ||
        what.find("reference_text") != std::string::npos ||
        what.find("model directory contains") != std::string::npos;
    return caller_error ? SK_ERR_INVALID_ARGUMENT : SK_ERR_BACKEND;
}

namespace {
SynthOutcome failed(const char *fn, const std::string &what) {
    return {classify_failure(what), std::string(fn) + ": audiocpp: " + what};
}

// Thrown from a push session's sink when the caller's callback returns false: the only way to stop a session that
// generates inside start_stream (StreamingTtsSessionBase resets and rethrows, streaming_tts_session.h:23-29). It is
// caught in synth_streaming and never crosses the C boundary.
struct StreamCancelled {};
}  // namespace

SynthOutcome synth_offline(rt::IOfflineVoiceTaskSession &session, const rt::TaskRequest &request, sk_audio_cb cb, void *user) {
    SynthOutcome out;
    try {
        session.prepare(rt::build_preparation_request(request));
        rt::TaskResult result = session.run(request);
        if (!result.audio_output.has_value()) {
            out = {SK_ERR_BACKEND, "sk_tts_synth: no audio produced"};
        } else {
            const auto &audio = *result.audio_output;
            const float *data = audio.samples.empty() ? nullptr : audio.samples.data();
            if (cb && !cb(data, audio.samples.size(), audio.sample_rate, audio.channels, user)) {
                // Ruling R8(s4): offline synth cannot be interrupted mid-run — the callback
                // returning false here discards an already-complete result, it does not abort
                // compute in progress.
                out = {SK_ERR_CANCELLED, "sk_tts_synth: cancelled"};
            }
        }
    } catch (const std::exception &ex) {
        out = failed("sk_tts_synth", ex.what());
    }
    return out;
}

// Streaming design §5.1 (facts §4, modelled on audio.cpp's app/streaming/streaming.cpp:117-144): a push session
// (StreamingOutputKind::FinalResult) gets a sink before start_stream and is never pulled — voxcpm1 would replay its
// chunks; a pull session (PullEvents) gets no sink and is pulled. Both forward audio_output (lfm2/lfm3 fill only it)
// and every named_audio_outputs entry, never an empty buffer. With no chunk at all, finish_stream()'s audio is
// delivered once; with none at all the request fails as an offline one does ("no audio produced"). The sink runs on this
// (the sk_tts_synth caller's) thread under the handle's lock, where cb always ran.
SynthOutcome synth_streaming(rt::IStreamingVoiceTaskSession &session, const rt::TaskRequest &request, sk_audio_cb cb, void *user) {
    SynthOutcome out;
    int  chunks    = 0;
    bool cancelled = false;   // decides the status even when a family rewraps the throw (voxcpm2)
    auto deliver = [&](const rt::AudioBuffer &audio) {
        if (audio.samples.empty() || cancelled) return;
        ++chunks;
        if (cb && !cb(audio.samples.data(), audio.samples.size(), audio.sample_rate, audio.channels, user)) {
            cancelled = true;
            throw StreamCancelled{};
        }
    };
    auto forward = [&](const rt::StreamEvent &event) {
        if (event.audio_output) deliver(*event.audio_output);
        for (const auto &named : event.named_audio_outputs) deliver(named.audio);
    };
    try {
        const bool pull = session.streaming_policy().output == rt::StreamingOutputKind::PullEvents;
        session.prepare(rt::build_preparation_request(request));
        session.set_stream_event_sink(pull ? rt::StreamEventCallback{} : rt::StreamEventCallback(forward));
        session.start_stream(request);   // a push family generates here, calling forward per chunk
        if (pull) {
            while (auto event = session.next_stream_event()) forward(*event);
        }
        rt::TaskResult final_result = session.finish_stream();
        // Fallback (report §2): a family that emits only the final result delivers it once.
        if (chunks == 0 && final_result.audio_output.has_value()) deliver(*final_result.audio_output);
    } catch (const StreamCancelled &) {
    } catch (const std::exception &ex) {
        if (!cancelled) out = failed("sk_tts_synth", ex.what());
    }
    if (cancelled) out = {SK_ERR_CANCELLED, "sk_tts_synth: cancelled"};
    // No chunk and no final audio (or only empty buffers, which are never handed on): the sentence produced nothing, an
    // error as it is offline, not a success the caller would take for a silent sentence.
    if (out.status == SK_OK && chunks == 0) out = {SK_ERR_BACKEND, "sk_tts_synth: no audio produced"};
    // Every request (success/cancel/failure) leaves the stream reset with no sink, so the next request on this handle
    // starts clean and no sink outlives this frame (it captures it) (report §2's reset() contract). Both are plain
    // audio.cpp calls, not exempt from the "audio.cpp throws std::exception" rule: letting one escape sk_tts_synth's
    // extern "C" boundary would std::terminate the process, so they get their own try/catch. A prior failure takes
    // priority in the returned status.
    try {
        session.set_stream_event_sink(nullptr);
        session.reset();
    } catch (const std::exception &ex) {
        if (out.status == SK_OK) out = failed("sk_tts_synth: reset", ex.what());
    }
    return out;
}

}  // namespace sk::tts
