#define SOKUJI_NATIVE_BUILD 1
#include "sokuji_native.h"
#include "sk_internal.h"
#include "sk_locale.h"
#include "sk_tts_request.h"

#include "engine/framework/core/backend.h"
#include "engine/framework/runtime/registry.h"
#include "engine/framework/runtime/model.h"
#include "engine/framework/runtime/session.h"

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <memory>
#include <mutex>
#include <random>
#include <string>
#include <system_error>
#include <vector>

namespace rt = engine::runtime;
namespace core = engine::core;

struct sk_tts {
    std::unique_ptr<rt::ILoadedVoiceModel>       model;
    std::unique_ptr<rt::IVoiceTaskSession>       session;
    rt::IOfflineVoiceTaskSession   *offline   = nullptr;   // both point into *session; never owned here
    rt::IStreamingVoiceTaskSession *streaming = nullptr;
    std::mutex mutex;

    std::string family;
    const sk::tts::FamilyInfo *info = nullptr;   // the family's row in sk_tts_request.cpp; static storage
    bool streaming_mode = false;                 // the session's mode: opts.mode, or the family's default (ABI 3)
    std::string load_language;   // sk_tts_options.language, lowercased: sanoTTS's voice language, which plan_request checks
    std::vector<std::string> preset_names;   // cached at load; see report §3

    // Voice state applied to every subsequent sk_tts_synth call (contract: "stored on the
    // handle and applied to every subsequent synth"). Setting one clears the other.
    bool          has_clone = false;
    rt::AudioBuffer clone_audio;
    std::string   clone_ref_text;
    bool          has_preset = false;
    std::string   preset_name;
};

namespace {

// audio.cpp has no status codes (report §5): every failure is a std::exception whose message
// is the only signal. Classify by substring — "does not exist" is our own path-resolution
// failure (package.cpp), "unknown ... session option" / "unsupported speaker" / "reference_text"
// are the families' own request-validation throws, both caller errors; everything else (model
// parse failures, backend/compute errors) is SK_ERR_BACKEND.
sk_status fail(const char *fn, const std::string &what) {
    sk::set_error(std::string(fn) + ": audiocpp: " + what);
    if (what.find("does not exist") != std::string::npos) return SK_ERR_NOT_FOUND;
    const bool caller_error =
        (what.find("unknown") != std::string::npos &&
         (what.find("session option") != std::string::npos || what.find("request option") != std::string::npos)) ||
        what.find("unsupported speaker") != std::string::npos ||
        what.find("reference_text") != std::string::npos ||
        what.find("model directory contains") != std::string::npos;
    return caller_error ? SK_ERR_INVALID_ARGUMENT : SK_ERR_BACKEND;
}

core::BackendType backend_type_for_kind(int32_t kind) {
    switch (kind) {
        case SK_DEVICE_CPU:    return core::BackendType::Cpu;
        case SK_DEVICE_VULKAN: return core::BackendType::Vulkan;
        case SK_DEVICE_METAL:  return core::BackendType::Metal;
        default:               return core::BackendType::BestAvailable;
    }
}

// engine::core::BackendConfig.device is relative to the OWNING ggml backend registry (e.g. the
// n-th Vulkan device), not sk_device.index, which is a flat index across every device sk_init
// enumerated (engine/framework/core/backend.cpp: find_device_by_backend_type). Recompute it
// here. Unused for BackendType::Cpu — init_backend's Cpu case never reads config.device.
int backend_relative_index(ggml_backend_dev_t dev) {
    ggml_backend_reg_t reg = ggml_backend_dev_backend_reg(dev);
    if (!reg) return 0;
    for (size_t i = 0; i < ggml_backend_reg_dev_count(reg); ++i)
        if (ggml_backend_reg_dev_get(reg, i) == dev) return static_cast<int>(i);
    return 0;
}

// Builds the per-call TaskRequest from the family's plan (sk_tts_request.h owns every per-family
// difference). Caller holds t->mutex. A non-empty plan.error is a caller error.
rt::TaskRequest build_request(const sk_tts *t, const char *text, const sk::tts::RequestPlan &plan) {
    rt::TaskRequest req;
    req.text_input = rt::Transcript{sk::tts::prepare_text(*t->info, text ? text : ""), plan.text_language};
    if (plan.send_clip) {
        rt::VoiceReference ref;
        ref.audio = t->clone_audio;
        rt::VoiceCondition voice;
        voice.speaker = std::move(ref);
        req.voice = std::move(voice);
    } else if (!plan.cached_voice_id.empty()) {
        rt::VoiceReference ref;
        ref.cached_voice_id = plan.cached_voice_id;
        rt::VoiceCondition voice;
        voice.speaker = std::move(ref);
        req.voice = std::move(voice);
    }
    for (const auto &[k, v] : plan.options) req.options[k] = v;
    return req;
}

// A fresh seed for one synthesis (RequestInputs::random_seed): 1 to 2^31-1, inside every family's seed range, never 0.
uint32_t draw_seed() {
    std::random_device rd;
    return std::uniform_int_distribution<uint32_t>(1u, 0x7fffffffu)(rd);
}

sk::tts::RequestPlan plan_for(const sk_tts *t, const char *text, const char *language, float speed) {
    // Read per request, so a test or a measurement can fix the seed (or stop fixing it) without reloading the model.
    const sk::tts::SeedSetting seed = sk::tts::seed_setting(std::getenv(sk::tts::kSeedVariable));
    if (!seed.error.empty()) {
        sk::tts::RequestPlan refused;
        refused.error = seed.error;
        return refused;
    }
    sk::tts::RequestInputs in;
    in.fixed_seed = seed.seed;
    in.random_seed = draw_seed();
    in.text = text ? text : "";
    in.language = language ? language : "";
    in.has_clone = t->has_clone;
    in.ref_text = t->clone_ref_text;
    in.has_preset = t->has_preset;
    in.preset = t->preset_name;
    in.load_language = t->load_language;
    in.speed = speed;
    in.streaming_session = t->streaming_mode;
    return sk::tts::plan_request(*t->info, in);
}

sk_status synth_offline(sk_tts *t, const rt::TaskRequest &request, sk_audio_cb cb, void *user) {
    sk_status rc = SK_OK;
    try {
        t->session->prepare(rt::build_preparation_request(request));
        rt::TaskResult result = t->offline->run(request);
        if (!result.audio_output.has_value()) {
            sk::set_error("sk_tts_synth: no audio produced");
            rc = SK_ERR_BACKEND;
        } else {
            const auto &audio = *result.audio_output;
            const float *data = audio.samples.empty() ? nullptr : audio.samples.data();
            if (cb && !cb(data, audio.samples.size(), audio.sample_rate, audio.channels, user)) {
                // Ruling R8(s4): offline synth cannot be interrupted mid-run — the callback
                // returning false here discards an already-complete result, it does not abort
                // compute in progress.
                sk::set_error("sk_tts_synth: cancelled");
                rc = SK_ERR_CANCELLED;
            }
        }
    } catch (const std::exception &ex) {
        rc = fail("sk_tts_synth", ex.what());
    }
    return rc;
}

// Thrown from a push session's sink when the caller's callback returns false: the only way to stop a session that
// generates inside start_stream (StreamingTtsSessionBase resets and rethrows, streaming_tts_session.h:23-29). It is
// caught in synth_streaming and never crosses the C boundary.
struct StreamCancelled {};

// Streaming design §5.1 (facts §4, modelled on audio.cpp's app/streaming/streaming.cpp:117-144): a push session
// (StreamingOutputKind::FinalResult) gets a sink before start_stream and is never pulled — voxcpm1 would replay its
// chunks; a pull session (PullEvents) gets no sink and is pulled. Both forward audio_output (lfm2/lfm3 fill only it)
// and every named_audio_outputs entry, never an empty buffer. With no chunk at all, finish_stream()'s audio is
// delivered once. The sink runs on this (the sk_tts_synth caller's) thread under t->mutex, where cb always ran.
sk_status synth_streaming(sk_tts *t, const rt::TaskRequest &request, sk_audio_cb cb, void *user) {
    sk_status rc = SK_OK;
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
        const bool pull = t->streaming->streaming_policy().output == rt::StreamingOutputKind::PullEvents;
        t->session->prepare(rt::build_preparation_request(request));
        t->streaming->set_stream_event_sink(pull ? rt::StreamEventCallback{} : rt::StreamEventCallback(forward));
        t->streaming->start_stream(request);   // a push family generates here, calling forward per chunk
        if (pull) {
            while (auto event = t->streaming->next_stream_event()) forward(*event);
        }
        rt::TaskResult final_result = t->streaming->finish_stream();
        // Fallback (report §2): a family that emits only the final result delivers it once.
        if (chunks == 0 && final_result.audio_output.has_value()) deliver(*final_result.audio_output);
    } catch (const StreamCancelled &) {
    } catch (const std::exception &ex) {
        if (!cancelled) rc = fail("sk_tts_synth", ex.what());
    }
    if (cancelled) {
        sk::set_error("sk_tts_synth: cancelled");
        rc = SK_ERR_CANCELLED;
    }
    // Every request (success/cancel/failure) leaves the stream reset with no sink, so the next request on this handle
    // starts clean and no sink outlives this frame (it captures it) (report §2's reset() contract). Both are plain
    // audio.cpp calls, not exempt from the "audio.cpp throws std::exception" rule: letting one escape this extern "C"
    // boundary would std::terminate the process, so they get their own try/catch. A prior failure takes priority in the
    // returned status.
    try {
        t->streaming->set_stream_event_sink(nullptr);
        t->streaming->reset();
    } catch (const std::exception &ex) {
        if (rc == SK_OK) rc = fail("sk_tts_synth: reset", ex.what());
    }
    return rc;
}

}  // namespace

extern "C" {

SK_API sk_status sk_tts_load(const char *model_path, const sk_device *device,
                              const sk_tts_options *opts, sk_tts **out) {
    sk::CtypeCLocale c_ctype;   // audio.cpp classifies UTF-8 bytes with std::isspace (sk_locale.h)
    if (out) *out = nullptr;
    if (!model_path || !*model_path || !opts || !opts->family || !*opts->family || !out) {
        sk::set_error("sk_tts_load: model_path, opts->family and out-pointer are required");
        return SK_ERR_INVALID_ARGUMENT;
    }

    const sk::tts::FamilyInfo *info = sk::tts::find_family(opts->family);
    if (!info) {
        sk::set_error(std::string("sk_tts_load: unknown family '") + opts->family +
                      "'; valid families: " + sk::tts::valid_family_names());
        return SK_ERR_INVALID_ARGUMENT;
    }
    const sk::tts::ModeChoice mode = sk::tts::choose_mode(*info, opts->mode);
    if (!mode.error.empty()) {
        sk::set_error("sk_tts_load: " + mode.error);
        return SK_ERR_INVALID_ARGUMENT;
    }

    core::BackendConfig backend{};
    {
        std::lock_guard<std::mutex> lock(sk::mutex());
        if (!sk::require_init("sk_tts_load")) return SK_ERR_NOT_INITIALISED;
        backend.threads = sk::threads();
        if (device) {
            const auto &devs = sk::devices();
            if (device->index < 0 || static_cast<size_t>(device->index) >= devs.size()) {
                sk::set_error("sk_tts_load: unknown device index " + std::to_string(device->index));
                return SK_ERR_INVALID_ARGUMENT;
            }
            ggml_backend_dev_t dev = devs[static_cast<size_t>(device->index)];
            backend.type = backend_type_for_kind(sk::kind_of(dev));
            backend.device = (backend.type == core::BackendType::Cpu) ? 0 : backend_relative_index(dev);
        } else {
            backend.type = core::BackendType::BestAvailable;   // device == NULL: audio.cpp's own default
        }
    }   // registry/model construction can take seconds; never hold the library lock for it

    // What the family needs at load (sk_tts_request.h): miotts's MioCodec beside the GGUF; the eSpeak data beside this
    // library (found once per process for all of them, this_process()), Kokoro's through its environment variable, the four
    // other eSpeak families' as a session option; sanoTTS's voice language; Sopro's voice cache. Anything missing is refused
    // as the caller's error before any weights load. A path the platform cannot spell throws from std::filesystem: the
    // caller's error too, never an exception out of this C function.
    std::string load_language = opts->language ? opts->language : "";
    std::transform(load_language.begin(), load_language.end(), load_language.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    sk::tts::SessionPlan session_plan;
    try {
        if (sk::tts::needs_espeak(*info)) {
            const sk::tts::EspeakReach espeak = sk::tts::ensure_espeak_data(sk::own_directory_path());
            if (!espeak.error.empty()) { sk::set_error("sk_tts_load: " + espeak.error); return SK_ERR_INVALID_ARGUMENT; }
            // Windows only, once per process (the folder is found once for every eSpeak family, and the variable is set
            // from then on): the data is read from somewhere other than beside the library, perhaps a copy in
            // %ProgramData%. A warning, so it reaches stderr with no log sink.
            if (const std::string note = sk::tts::espeak_note("kokoro_tts", espeak); !note.empty())
                sk::log_line(2, ("sk_tts_load: " + note).c_str());
        }
        const sk::tts::SessionInputs session_in{std::filesystem::u8path(model_path), sk::own_directory_path(),
                                                opts->language ? opts->language : ""};
        session_plan = sk::tts::plan_session(*info, session_in);
    } catch (const std::exception &ex) {
        sk::set_error(std::string("sk_tts_load: ") + ex.what());
        return SK_ERR_INVALID_ARGUMENT;
    }
    if (!session_plan.error.empty()) { sk::set_error("sk_tts_load: " + session_plan.error); return SK_ERR_INVALID_ARGUMENT; }
    // Windows only, on the load that found the folder (once per process, whichever eSpeak family it was): the eSpeak
    // families' data is read as Kokoro's is, from somewhere other than beside the library (sk_tts_request.h, espeak_note).
    if (!session_plan.note.empty()) sk::log_line(2, ("sk_tts_load: " + session_plan.note).c_str());

    auto *h = new sk_tts();
    try {
        // No other thread can reach h yet (it isn't published to *out until the very end), so
        // this lock is uncontended — held anyway so "all access is serialised per handle"
        // (header contract) covers load-time session construction too, not just post-load
        // calls.
        std::lock_guard<std::mutex> lock(h->mutex);
        rt::ModelRegistry registry = rt::make_default_registry();   // cheap; not retained (report §1)

        rt::ModelLoadRequest load_request;
        load_request.model_path = std::filesystem::path(model_path);
        load_request.family_hint = info->engine_family;
        if (std::strcmp(info->name, "pocket_tts") == 0) {
            load_request.options["language"] = (opts->language && *opts->language) ? opts->language : "english";
        }

        rt::ModelInspection inspection = registry.inspect(load_request);
        h->model = registry.load(load_request);

        rt::TaskSpec task_spec;
        // fireredtts3 Base refuses a Tts session (session.cpp:270-272): it only clones.
        task_spec.task = info->task == sk::tts::Task::VoiceCloning ? rt::VoiceTaskKind::VoiceCloning : rt::VoiceTaskKind::Tts;
        task_spec.mode = mode.streaming ? rt::RunMode::Streaming : rt::RunMode::Offline;

        rt::SessionOptions session_options;
        session_options.backend = backend;
        for (const auto &[key, value] : session_plan.options) session_options.options[key] = value;

        // Session created AT LOAD (report §9's Xcode precedent): one long-lived session per
        // handle, reused across every sk_tts_synth call.
        h->session   = h->model->create_task_session(task_spec, session_options);
        h->offline   = dynamic_cast<rt::IOfflineVoiceTaskSession *>(h->session.get());
        h->streaming = dynamic_cast<rt::IStreamingVoiceTaskSession *>(h->session.get());
        if (mode.streaming) {
            if (!h->streaming) throw std::runtime_error(std::string(info->name) + " session does not support streaming");
        } else {
            if (!h->offline) throw std::runtime_error(std::string(info->name) + " session does not support offline execution");
        }

        // Presets: only supertonic and pocket_tts expose them programmatically (report §3);
        // cached now so sk_tts_presets never needs to inspect() again.
        if (std::strcmp(info->name, "supertonic") == 0) {
            static const std::string kPrefix = "voice_style_";
            for (const auto &asset : inspection.discovered_configs) {
                if (asset.id.compare(0, kPrefix.size(), kPrefix) == 0)
                    h->preset_names.push_back(asset.id.substr(kPrefix.size()));
            }
            std::sort(h->preset_names.begin(), h->preset_names.end());
        } else if (std::strcmp(info->name, "pocket_tts") == 0) {
            // Presets live in embeddings/*.safetensors next to the GGUF FILE ON DISK, not
            // under inspection.model_root: for a GGUF with embedded sidecars, model_root is
            // the materialized $TMPDIR snapshot (config/tokenizer only — see the README's
            // model-directory note), which never contains embeddings/. audio.cpp itself
            // resolves voice presets against tensor_source->source_path().parent_path()
            // (voice_asset_root, pocket_tts/assets.cpp:153, consumed at session.cpp:347) —
            // mirror that here instead of the materialized root.
            std::error_code ec;
            const bool model_is_file = std::filesystem::is_regular_file(load_request.model_path, ec);
            const std::filesystem::path gguf_parent_dir =
                model_is_file ? load_request.model_path.parent_path() : load_request.model_path;
            const std::filesystem::path emb_dir = gguf_parent_dir / "embeddings";
            if (std::filesystem::is_directory(emb_dir, ec)) {
                for (const auto &entry : std::filesystem::directory_iterator(emb_dir, ec)) {
                    if (entry.path().extension() == ".safetensors")
                        h->preset_names.push_back(entry.path().stem().string());
                }
            }
            std::sort(h->preset_names.begin(), h->preset_names.end());
        }

        if (h->preset_names.empty()) h->preset_names = sk::tts::static_presets(*info);
        h->family = info->name;
        h->info   = info;
        h->streaming_mode = mode.streaming;
        h->load_language = std::move(load_language);
    } catch (const std::exception &ex) {
        const sk_status rc = fail("sk_tts_load", ex.what());
        delete h;
        return rc;
    }

    *out = h;
    return SK_OK;
}

SK_API sk_status sk_tts_capabilities(sk_tts *t, sk_tts_caps *out) {
    if (!t || !out) { sk::set_error("sk_tts_capabilities: handle and out-pointer are required"); return SK_ERR_INVALID_ARGUMENT; }
    std::lock_guard<std::mutex> lock(t->mutex);
    out->streaming           = t->streaming_mode;
    out->clones              = t->info->clones;
    out->transcript_required = t->info->transcript_required;
    out->sample_rate         = t->info->default_rate;
    return SK_OK;
}

SK_API sk_status sk_tts_presets(sk_tts *t, sk_text_cb on_name, void *user) {
    sk::CtypeCLocale c_ctype;   // audio.cpp classifies UTF-8 bytes with std::isspace (sk_locale.h)
    if (!t) { sk::set_error("sk_tts_presets: handle is required"); return SK_ERR_INVALID_ARGUMENT; }
    std::lock_guard<std::mutex> lock(t->mutex);
    for (const auto &name : t->preset_names) {
        if (on_name && !on_name(name.c_str(), user)) {
            sk::set_error("sk_tts_presets: cancelled");
            return SK_ERR_CANCELLED;
        }
    }
    return SK_OK;
}

SK_API sk_status sk_tts_set_voice(sk_tts *t, const float *ref_pcm, size_t n, int32_t sample_rate,
                                   const char *ref_text) {
    sk::CtypeCLocale c_ctype;   // audio.cpp classifies UTF-8 bytes with std::isspace (sk_locale.h)
    if (!t || !ref_pcm || n == 0 || sample_rate <= 0) {
        sk::set_error("sk_tts_set_voice: handle, ref_pcm (n > 0) and a positive sample_rate are required");
        return SK_ERR_INVALID_ARGUMENT;
    }
    std::lock_guard<std::mutex> lock(t->mutex);
    if (!t->info->clones) {
        sk::set_error(std::string("sk_tts_set_voice: family '") + t->family + "' does not support voice cloning");
        return SK_ERR_INVALID_ARGUMENT;
    }
    if (t->info->transcript_required && (!ref_text || !*ref_text)) {
        sk::set_error(std::string("sk_tts_set_voice: family '") + t->family + "' requires ref_text with a reference clip");
        return SK_ERR_INVALID_ARGUMENT;
    }

    t->clone_audio.sample_rate = sample_rate;
    t->clone_audio.channels    = 1;
    t->clone_audio.samples.assign(ref_pcm, ref_pcm + n);
    t->clone_ref_text = ref_text ? ref_text : "";
    t->has_clone  = true;
    t->has_preset = false;
    t->preset_name.clear();
    return SK_OK;
}

SK_API sk_status sk_tts_set_preset(sk_tts *t, const char *name) {
    sk::CtypeCLocale c_ctype;   // audio.cpp classifies UTF-8 bytes with std::isspace (sk_locale.h)
    if (!t || !name || !*name) { sk::set_error("sk_tts_set_preset: handle and name are required"); return SK_ERR_INVALID_ARGUMENT; }
    std::lock_guard<std::mutex> lock(t->mutex);
    // supertonic and pocket_tts advertise a COMPLETE, authoritative preset list (report §3:
    // supertonic's fixed style set via inspect(), pocket_tts's embeddings/ directory) —
    // validate against it so a typo fails immediately with a helpful message instead of
    // surfacing later as an opaque "unsupported speaker"-style exception at synth time.
    // qwen3_tts (CustomVoice speaker names are not enumerable through this API, report §3),
    // moss_tts_nano and omnivoice have no discoverable preset list at all, so stay permissive
    // there and let the engine's own request validation apply at synth.
    // Every family whose voices are known up front refuses a name it does not have, here, rather than at
    // synth time (supertonic/pocket_tts list theirs at load; static_presets lists the rest).
    if (!t->preset_names.empty() || t->family == "supertonic" || t->family == "pocket_tts") {
        const bool known = std::find(t->preset_names.begin(), t->preset_names.end(), name) != t->preset_names.end();
        if (!known) {
            std::string available;
            for (const auto &n : t->preset_names) { if (!available.empty()) available += ", "; available += n; }
            sk::set_error(std::string("sk_tts_set_preset: unknown preset '") + name + "' for family '" + t->family +
                          "'; available: " + (available.empty() ? "(none)" : available));
            return SK_ERR_INVALID_ARGUMENT;
        }
    }
    t->preset_name = name;
    t->has_preset  = true;
    // "clears any clone state" (header contract).
    t->has_clone = false;
    t->clone_audio = rt::AudioBuffer{};
    t->clone_ref_text.clear();
    return SK_OK;
}

SK_API sk_status sk_tts_synth(sk_tts *t, const char *text, const char *language, float speed,
                               sk_audio_cb on_audio, void *user) {
    sk::CtypeCLocale c_ctype;   // audio.cpp classifies UTF-8 bytes with std::isspace (sk_locale.h)
    if (!t || !text) { sk::set_error("sk_tts_synth: handle and text are required"); return SK_ERR_INVALID_ARGUMENT; }
    if (!(speed > 0.0f)) {   // catches <= 0 and NaN (NaN > 0.0f is false); supertonic's own
                              // speaking_rate check throws for this, which would otherwise
                              // classify as SK_ERR_BACKEND rather than a caller error
        sk::set_error("sk_tts_synth: speed must be positive");
        return SK_ERR_INVALID_ARGUMENT;
    }
    std::lock_guard<std::mutex> lock(t->mutex);
    const sk::tts::RequestPlan plan = plan_for(t, text, language, speed);
    if (!plan.error.empty()) {
        sk::set_error("sk_tts_synth: " + plan.error);
        return SK_ERR_INVALID_ARGUMENT;
    }
    const rt::TaskRequest request = build_request(t, text, plan);
    return t->streaming_mode ? synth_streaming(t, request, on_audio, user)
                                : synth_offline(t, request, on_audio, user);
}

SK_API void sk_tts_unload(sk_tts *t) {
    if (!t) return;
    {
        std::lock_guard<std::mutex> lock(t->mutex);
        t->session.reset();
        t->model.reset();
        t->offline   = nullptr;
        t->streaming = nullptr;
    }
    delete t;
}

}  // extern "C"
