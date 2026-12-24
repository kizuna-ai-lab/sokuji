#define SOKUJI_NATIVE_BUILD 1
#include "sokuji_native.h"
#include "sk_internal.h"

#include "transcribe.h"
#include "transcribe/diarize.h"
#include "transcribe/nemotron3_diar.h"
#include "transcribe/sortformer.h"

#include <algorithm>
#include <cstdint>
#include <mutex>
#include <string>
#include <vector>

// All compute on a model holds `mutex`: the engine allows one compute in flight per model.
struct sk_diar_model {
    transcribe_model *model = nullptr;
    int               threads = 0;
    std::mutex        mutex;
    sk_diar_info      info{};
};

struct sk_diar_stream {
    sk_diar_model              *model = nullptr;
    transcribe_diarize_session *session = nullptr;
    bool                        live = false;     // false once a feed failed
    std::vector<sk_diar_turn>   turns;
};

namespace {

// It runs all session long beside recognition, a short step at a time, and more workers mostly spin: on a 20-core Arm
// CPU, 8 threads take 0.70 of real time on 5.6 cores, 12 take 0.65 on 7.7 (4 take 1.25: they cannot keep up).
constexpr int kMaxThreads = 8;

sk_status map_status(transcribe_status st) {
    switch (st) {
        case TRANSCRIBE_OK:                      return SK_OK;
        case TRANSCRIBE_ERR_FILE_NOT_FOUND:      return SK_ERR_NOT_FOUND;
        case TRANSCRIBE_ERR_ABORTED:             return SK_ERR_CANCELLED;
        case TRANSCRIBE_ERR_OOM:
        case TRANSCRIBE_ERR_BACKEND:
        case TRANSCRIBE_ERR_GGUF:
        case TRANSCRIBE_ERR_UNSUPPORTED_ARCH:
        case TRANSCRIBE_ERR_UNSUPPORTED_VARIANT: return SK_ERR_BACKEND;
        case TRANSCRIBE_ERR_INVALID_ARG:
        case TRANSCRIBE_ERR_BAD_STRUCT_SIZE:
        case TRANSCRIBE_ERR_NOT_IMPLEMENTED:
        case TRANSCRIBE_ERR_UNSUPPORTED_ROLE:    return SK_ERR_INVALID_ARGUMENT;
        default:                                 return SK_ERR_INTERNAL;
    }
}

sk_status fail(const char *fn, transcribe_status st) {
    sk::set_error(std::string(fn) + ": " + transcribe_status_string(st));
    return map_status(st);
}

sk_status invalid(const std::string &message) {
    sk::set_error(message);
    return SK_ERR_INVALID_ARGUMENT;
}

transcribe_backend_request backend_for(int32_t kind) {
    switch (kind) {
        case SK_DEVICE_CPU:    return TRANSCRIBE_BACKEND_CPU;
        case SK_DEVICE_VULKAN: return TRANSCRIBE_BACKEND_VULKAN;
        case SK_DEVICE_METAL:  return TRANSCRIBE_BACKEND_METAL;
        default:               return TRANSCRIBE_BACKEND_AUTO;
    }
}

// The default operating point is the offline one (30 s behind): a live stream asks for ~1 s.
transcribe_status begin_low_latency(const transcribe_model *model, transcribe_diarize_session *session) {
    transcribe_diarize_params dp;
    transcribe_diarize_params_init(&dp);
    transcribe_nemotron3_diar_diarize_ext nemotron;
    transcribe_sortformer_diarize_ext sortformer;
    if (transcribe_model_accepts_ext_kind(model, TRANSCRIBE_EXT_SLOT_DIARIZE_RUN, TRANSCRIBE_EXT_KIND_NEMOTRON3_DIAR_DIARIZE)) {
        transcribe_nemotron3_diar_diarize_ext_init(&nemotron);
        nemotron.preset = TRANSCRIBE_NEMOTRON3_DIAR_PRESET_LOW_LATENCY;
        dp.family = &nemotron.ext;
    } else if (transcribe_model_accepts_ext_kind(model, TRANSCRIBE_EXT_SLOT_DIARIZE_RUN, TRANSCRIBE_EXT_KIND_SORTFORMER_DIARIZE)) {
        transcribe_sortformer_diarize_ext_init(&sortformer);
        sortformer.preset = TRANSCRIBE_SORTFORMER_PRESET_LOW_LATENCY;
        dp.family = &sortformer.ext;
    } else {
        return TRANSCRIBE_ERR_NOT_IMPLEMENTED;
    }
    return transcribe_diarize_stream_begin(session, &dp);
}

}  // namespace

extern "C" {

SK_API sk_status sk_diar_load(const char *gguf, const sk_device *device, sk_diar_model **out) {
    if (out) *out = nullptr;
    if (!gguf || !*gguf || !out) return invalid("sk_diar_load: gguf path and out-pointer are required");

    transcribe_model_load_params lp;
    transcribe_model_load_params_init(&lp);
    int threads = 0;
    {
        std::lock_guard<std::mutex> lock(sk::mutex());
        if (!sk::require_init("sk_diar_load")) return SK_ERR_NOT_INITIALISED;
        threads = std::min(sk::threads(), kMaxThreads);
        if (device) {
            const auto &devs = sk::devices();
            if (device->index < 0 || static_cast<size_t>(device->index) >= devs.size()) {
                return invalid("sk_diar_load: unknown device index " + std::to_string(device->index));
            }
            ggml_backend_dev_t dev = devs[static_cast<size_t>(device->index)];
            lp.backend = backend_for(sk::kind_of(dev));
            lp.device  = reinterpret_cast<transcribe_device_t>(dev);
        } else {
            lp.backend = TRANSCRIBE_BACKEND_AUTO;
        }
    }   // never hold the library lock for a load

    transcribe_model *model = nullptr;
    transcribe_status st = transcribe_model_load_file(gguf, &lp, &model);
    if (st != TRANSCRIBE_OK) return fail("sk_diar_load", st);
    transcribe_diarize_info info;
    transcribe_diarize_info_init(&info);
    st = transcribe_diarize_get_info(model, &info);
    if (st != TRANSCRIBE_OK || !info.supports_streaming) {
        transcribe_model_free(model);
        return invalid("sk_diar_load: not a streaming speaker model");
    }
    auto *m = new sk_diar_model;
    m->model = model;
    m->threads = threads;
    m->info.sample_rate = info.sample_rate;
    m->info.max_speakers = info.max_speakers;
    *out = m;
    return SK_OK;
}

SK_API sk_status sk_diar_get_info(sk_diar_model *m, sk_diar_info *out) {
    if (!m || !out) return invalid("sk_diar_get_info: model and out-pointer are required");
    *out = m->info;
    return SK_OK;
}

SK_API sk_status sk_diar_stream_open(sk_diar_model *m, sk_diar_stream **out) {
    if (out) *out = nullptr;
    if (!m || !out) return invalid("sk_diar_stream_open: model and out-pointer are required");
    std::lock_guard<std::mutex> lock(m->mutex);
    transcribe_diarize_session_params sp;
    transcribe_diarize_session_params_init(&sp);
    sp.n_threads = m->threads;
    transcribe_diarize_session *session = nullptr;
    transcribe_status st = transcribe_diarize_session_init(m->model, &sp, &session);
    if (st != TRANSCRIBE_OK) return fail("sk_diar_stream_open: session", st);
    st = begin_low_latency(m->model, session);
    if (st != TRANSCRIBE_OK) {
        transcribe_diarize_session_free(session);
        return fail("sk_diar_stream_open", st);
    }
    auto *s = new sk_diar_stream;
    s->model = m;
    s->session = session;
    s->live = true;
    *out = s;
    return SK_OK;
}

SK_API sk_status sk_diar_stream_feed(sk_diar_stream *s, const float *pcm, size_t n, int64_t since_ms, sk_diar_update *out) {
    if (!s || !out || (!pcm && n > 0) || n > static_cast<size_t>(INT32_MAX)) {
        return invalid("sk_diar_stream_feed: stream, out-pointer and pcm (n <= INT32_MAX) are required");
    }
    *out = {};
    std::lock_guard<std::mutex> lock(s->model->mutex);
    if (!s->live) return invalid("sk_diar_stream_feed: the stream has ended");
    if (n > 0) {
        const transcribe_status st = transcribe_diarize_stream_feed(s->session, pcm, static_cast<int>(n));
        if (st != TRANSCRIBE_OK) {
            // Refused input (NaN) changes nothing; anything else ended the engine's stream.
            if (st != TRANSCRIBE_ERR_INVALID_ARG) s->live = false;
            return fail("sk_diar_stream_feed", st);
        }
    }
    transcribe_diarize_result r;
    transcribe_diarize_result_init(&r);
    transcribe_status st = transcribe_diarize_get_result(s->session, &r);
    if (st != TRANSCRIBE_OK) return fail("sk_diar_stream_feed: result", st);
    s->turns.clear();
    for (int i = 0; i < r.n_segments; ++i) {
        transcribe_speaker_segment g;
        transcribe_speaker_segment_init(&g);
        st = transcribe_diarize_get_segment(s->session, i, &g);
        if (st != TRANSCRIBE_OK) return fail("sk_diar_stream_feed: segment", st);
        if (g.speaker_id > 0 && g.t1_ms > since_ms) s->turns.push_back({g.t0_ms, g.t1_ms, g.speaker_id});
    }
    std::sort(s->turns.begin(), s->turns.end(), [](const sk_diar_turn &a, const sk_diar_turn &b) {
        return a.t0_ms != b.t0_ms ? a.t0_ms < b.t0_ms : a.speaker < b.speaker;
    });
    out->processed_ms = r.processed_ms;
    out->n_turns = static_cast<int32_t>(s->turns.size());
    out->turns = s->turns.empty() ? nullptr : s->turns.data();
    return SK_OK;
}

SK_API void sk_diar_stream_close(sk_diar_stream *s) {
    if (!s) return;
    {
        std::lock_guard<std::mutex> lock(s->model->mutex);
        transcribe_diarize_session_free(s->session);
    }
    delete s;
}

SK_API void sk_diar_unload(sk_diar_model *m) {
    if (!m) return;
    {
        std::lock_guard<std::mutex> lock(m->mutex);
        transcribe_model_free(m->model);
        m->model = nullptr;
    }
    delete m;
}

}  // extern "C"
