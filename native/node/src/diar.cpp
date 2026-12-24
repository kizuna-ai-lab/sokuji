// diarLoad, DiarModel and DiarStream (speaker labels). A load runs on the misc worker; each
// loaded model then owns a HandleWorker, and every call on its streams is a job on that worker,
// in call order. Unlike AsrStream's, a stream's native open is reported by openStream()'s promise.
#include "addon.h"
#include "args.h"
#include "errors.h"
#include "job.h"
#include "model.h"
#include "worker.h"

#include <napi.h>
#include <sokuji_native.h>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace sk_node {
namespace {

// One open native stream; null once closed. Read and written only on the model's worker thread
// (or once that thread has ended, by the handle's Unload).
struct NativeStream {
    sk_diar_stream *stream = nullptr;
};

// The model handle, shared by the DiarModel object and its jobs. Unload() closes the open
// streams first: the header requires every stream closed before its model is unloaded.
class DiarHandle {
public:
    DiarHandle() = default;
    ~DiarHandle() { Unload(); }
    DiarHandle(const DiarHandle &) = delete;
    DiarHandle &operator=(const DiarHandle &) = delete;

    void Adopt(sk_diar_model *m) noexcept { m_.store(m); }
    sk_diar_model *get() const noexcept { return m_.load(); }
    void Unload() noexcept {
        if (sk_diar_model *m = m_.exchange(nullptr)) {
            for (const auto &s : streams_) CloseNative(*s);
            streams_.clear();
            sk_diar_unload(m);
        }
    }

    sk_status Open(const std::shared_ptr<NativeStream> &s) {
        streams_.reserve(streams_.size() + 1);   // may throw before anything is opened
        const sk_status st = sk_diar_stream_open(get(), &s->stream);
        if (st == SK_OK) streams_.push_back(s);
        return st;
    }
    void Close(const std::shared_ptr<NativeStream> &s) noexcept {
        CloseNative(*s);
        streams_.erase(std::remove(streams_.begin(), streams_.end(), s), streams_.end());
    }

private:
    static void CloseNative(NativeStream &s) noexcept {
        if (sk_diar_stream *p = std::exchange(s.stream, nullptr)) sk_diar_stream_close(p);
    }

    std::atomic<sk_diar_model *> m_{nullptr};
    std::vector<std::shared_ptr<NativeStream>> streams_;
};

struct LoadedDiar {
    std::shared_ptr<DiarHandle> handle;
    int32_t max_speakers = 0;
    std::string path;   // for the finalizer's warning
};

class DiarModel : public Napi::ObjectWrap<DiarModel> {
public:
    static Napi::Function Define(Napi::Env env);
    explicit DiarModel(const Napi::CallbackInfo &info);
    ~DiarModel() override { life_.Teardown(handle_); }

private:
    friend class DiarStream;

    Napi::Value MaxSpeakers(const Napi::CallbackInfo &info) { return Napi::Number::New(info.Env(), max_speakers_); }
    Napi::Value OpenStream(const Napi::CallbackInfo &info);
    Napi::Value Unload(const Napi::CallbackInfo &info);

    std::shared_ptr<DiarHandle> handle_;
    ModelLifecycle life_;
    int32_t max_speakers_ = 0;
};

// What openStream() hands the DiarStream constructor, through an External.
struct OpenedDiar {
    DiarModel *model;
    std::shared_ptr<NativeStream> stream;
};

class DiarStream : public Napi::ObjectWrap<DiarStream> {
public:
    static Napi::Function Define(Napi::Env env);
    explicit DiarStream(const Napi::CallbackInfo &info);

private:
    Napi::Value Feed(const Napi::CallbackInfo &info);
    Napi::Value Close(const Napi::CallbackInfo &info);

    DiarModel *model_ = nullptr;        // alive while model_ref_ is held
    Napi::ObjectReference model_ref_;
    std::shared_ptr<NativeStream> stream_;
    bool closed_ = false;
};

class OpenJob : public Job {
public:
    OpenJob(std::shared_ptr<DiarHandle> handle, DiarModel *model)
        : Job("sk_diar_stream_open"), handle_(std::move(handle)), opened_{model, std::make_shared<NativeStream>()} {}

    void execute() override {
        if (handle_->get() == nullptr) return Fail("sk_diar_stream_open", SK_ERR_NOT_INITIALISED, "model is unloaded");
        const sk_status st = handle_->Open(opened_.stream);
        if (st != SK_OK) Fail("sk_diar_stream_open", st);
    }

    void settle(Napi::Env env) override {
        if (failed()) return RejectStatus(env);
        Resolve(Data(env).diar_stream.New({Napi::External<OpenedDiar>::New(env, &opened_)}));
    }

private:
    std::shared_ptr<DiarHandle> handle_;
    OpenedDiar opened_;   // its model object is the job's owner, alive until this settles
};

// sk_diar_stream_feed. The turns belong to the stream until its next call: copied here.
class DiarFeedJob : public Job {
public:
    DiarFeedJob(std::shared_ptr<DiarHandle> handle, std::shared_ptr<NativeStream> stream, std::vector<float> pcm, int64_t since_ms)
        : Job("sk_diar_stream_feed"), handle_(std::move(handle)), stream_(std::move(stream)), pcm_(std::move(pcm)), since_ms_(since_ms) {}

    void execute() override {
        if (stream_->stream == nullptr) return Fail("sk_diar_stream_feed", SK_ERR_NOT_INITIALISED, "model is unloaded");
        sk_diar_update out{};
        const sk_status st = sk_diar_stream_feed(stream_->stream, pcm_.data(), pcm_.size(), since_ms_, &out);
        if (st != SK_OK) return Fail("sk_diar_stream_feed", st);
        processed_ms_ = out.processed_ms;
        if (out.n_turns > 0) turns_.assign(out.turns, out.turns + out.n_turns);
    }

    void settle(Napi::Env env) override {
        if (failed()) return RejectStatus(env);
        Napi::Array turns = Napi::Array::New(env, turns_.size());
        for (size_t i = 0; i < turns_.size(); ++i) {
            Napi::Object t = Napi::Object::New(env);
            t.Set("t0Ms", Napi::Number::New(env, static_cast<double>(turns_[i].t0_ms)));
            t.Set("t1Ms", Napi::Number::New(env, static_cast<double>(turns_[i].t1_ms)));
            t.Set("speaker", Napi::Number::New(env, turns_[i].speaker));
            turns.Set(static_cast<uint32_t>(i), t);
        }
        Napi::Object o = Napi::Object::New(env);
        o.Set("processedMs", Napi::Number::New(env, static_cast<double>(processed_ms_)));
        o.Set("turns", turns);
        Resolve(o);
    }

private:
    std::shared_ptr<DiarHandle> handle_;
    std::shared_ptr<NativeStream> stream_;
    std::vector<float> pcm_;
    int64_t since_ms_;
    int64_t processed_ms_ = 0;
    std::vector<sk_diar_turn> turns_;
};

// sk_diar_stream_close, behind the stream's other calls. Native only. Should it never run, the
// model's unload closes the stream instead.
class DiarCloseJob : public Job {
public:
    DiarCloseJob(std::shared_ptr<DiarHandle> handle, std::shared_ptr<NativeStream> stream)
        : Job("sk_diar_stream_close"), handle_(std::move(handle)), stream_(std::move(stream)) {}

    void execute() override { handle_->Close(stream_); }
    void settle(Napi::Env) override {}

private:
    std::shared_ptr<DiarHandle> handle_;
    std::shared_ptr<NativeStream> stream_;
};

class DiarLoadJob : public Job {
public:
    DiarLoadJob(std::string path, std::optional<int32_t> device)
        : Job("sk_diar_load"), path_(std::move(path)), device_(device) {}

    void execute() override {
        auto handle = std::make_shared<DiarHandle>();   // allocated first: a load is never leaked
        sk_device dev{};
        if (device_) dev.index = *device_;
        sk_diar_model *m = nullptr;
        sk_status st = sk_diar_load(path_.c_str(), device_ ? &dev : nullptr, &m);
        if (st != SK_OK) return Fail("sk_diar_load", st);
        handle->Adopt(m);
        sk_diar_info raw{};
        st = sk_diar_get_info(m, &raw);
        if (st != SK_OK) return Fail("sk_diar_get_info", st);
        loaded_.max_speakers = raw.max_speakers;
        loaded_.handle = std::move(handle);
        loaded_.path = path_;
    }

    void settle(Napi::Env env) override {
        if (failed()) return RejectStatus(env);
        Resolve(Data(env).diar_model.New({Napi::External<LoadedDiar>::New(env, &loaded_)}));
    }

private:
    std::string path_;
    std::optional<int32_t> device_;
    LoadedDiar loaded_;
};

Napi::Function DiarModel::Define(Napi::Env env) {
    return DefineClass(env, "DiarModel",
                       {
                           InstanceAccessor("maxSpeakers", &DiarModel::MaxSpeakers, nullptr, napi_enumerable),
                           InstanceMethod("openStream", &DiarModel::OpenStream),
                           InstanceMethod("unload", &DiarModel::Unload),
                       });
}

DiarModel::DiarModel(const Napi::CallbackInfo &info) : Napi::ObjectWrap<DiarModel>(info) {
    if (info.Length() != 1 || !info[0].IsExternal()) throw Napi::TypeError::New(info.Env(), "DiarModel: use diarLoad()");
    LoadedDiar *loaded = info[0].As<Napi::External<LoadedDiar>>().Data();
    max_speakers_ = loaded->max_speakers;
    life_.Start(info.Env(), "DiarModel(" + loaded->path + ")");
    handle_ = loaded->handle;
}

// openStream() → Promise<DiarStream>. Any number may be open; each numbers its own speakers.
Napi::Value DiarModel::OpenStream(const Napi::CallbackInfo &info) {
    Napi::Env env = info.Env();
    if (life_.Unloading()) return RejectedUnloaded(env, "sk_diar_stream_open");
    return Submit(env, life_.worker(), std::make_unique<OpenJob>(handle_, this), Value());
}

Napi::Value DiarModel::Unload(const Napi::CallbackInfo &info) {
    return life_.Unload(info.Env(), Value(), "sk_diar_unload", handle_);
}

Napi::Function DiarStream::Define(Napi::Env env) {
    return DefineClass(env, "DiarStream",
                       {
                           InstanceMethod("feed", &DiarStream::Feed),
                           InstanceMethod("close", &DiarStream::Close),
                       });
}

DiarStream::DiarStream(const Napi::CallbackInfo &info) : Napi::ObjectWrap<DiarStream>(info) {
    if (info.Length() != 1 || !info[0].IsExternal()) {
        throw Napi::TypeError::New(info.Env(), "DiarStream: use DiarModel.openStream()");
    }
    OpenedDiar *opened = info[0].As<Napi::External<OpenedDiar>>().Data();
    model_ = opened->model;
    model_ref_ = Napi::Persistent(model_->Value());
    stream_ = opened->stream;
}

// feed(pcm, sinceMs = 0) → Promise<{ processedMs, turns }>
Napi::Value DiarStream::Feed(const Napi::CallbackInfo &info) {
    Napi::Env env = info.Env();
    std::vector<float> pcm = Float32Arg(info, 0, "feed: pcm");
    int64_t since_ms = 0;
    if (info.Length() > 1 && !info[1].IsUndefined()) {
        if (!info[1].IsNumber()) throw Napi::TypeError::New(env, "feed: sinceMs must be a number");
        since_ms = info[1].As<Napi::Number>().Int64Value();
    }
    if (closed_) {
        return Rejected(env, MakeNativeError(env, SK_ERR_INVALID_ARGUMENT, StatusText("sk_diar_stream_feed", "stream is closed")).Value());
    }
    if (model_->life_.Unloading()) return RejectedUnloaded(env, "sk_diar_stream_feed");
    return Submit(env, model_->life_.worker(), std::make_unique<DiarFeedJob>(model_->handle_, stream_, std::move(pcm), since_ms), Value());
}

// close(): idempotent, returns at once. A stream collected while open is closed by its model's unload.
Napi::Value DiarStream::Close(const Napi::CallbackInfo &info) {
    if (!closed_) {
        closed_ = true;
        if (!model_->life_.Unloading()) model_->life_.worker().post(std::make_unique<DiarCloseJob>(model_->handle_, stream_));
    }
    return info.Env().Undefined();
}

// diarLoad(path, deviceIndex | null) → Promise<DiarModel>
Napi::Value DiarLoad(const Napi::CallbackInfo &info) {
    std::string path = StringArg(info, 0, "diarLoad: path");
    std::optional<int32_t> device = DeviceArg(info, 1, "diarLoad: deviceIndex");
    return Submit(info.Env(), MiscWorker(), std::make_unique<DiarLoadJob>(std::move(path), device));
}

}  // namespace

void RegisterDiar(Napi::Env env, Napi::Object exports) {
    Data(env).diar_model = Napi::Persistent(DiarModel::Define(env));
    Data(env).diar_stream = Napi::Persistent(DiarStream::Define(env));
    exports.Set("diarLoad", Napi::Function::New(env, DiarLoad, "diarLoad"));
}

}  // namespace sk_node
