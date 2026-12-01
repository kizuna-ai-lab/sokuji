// sk_tts_synth's two paths (src/sk_tts_synth.h) on sessions of our own, no model: what a request comes to when its
// session delivers chunks, a final result only, nothing at all, throws, or is cancelled. Pull sessions (PullEvents) and
// push sessions (FinalResult, which generate inside start_stream through the sink) both.
#include "sk_tts_synth.h"

#include <cstdio>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace rt = engine::runtime;
using namespace sk::tts;

static int failures = 0;
#define EXPECT(cond, msg)                                                                     \
    do {                                                                                      \
        if (!(cond)) { std::printf("FAIL %s:%d %s\n", __FILE__, __LINE__, msg); ++failures; } \
    } while (0)

static rt::AudioBuffer buffer(const std::vector<float> &samples) {
    rt::AudioBuffer b;
    b.sample_rate = 24000;
    b.channels = 1;
    b.samples = samples;
    return b;
}

// What a fake session does with one request.
struct Script {
    bool pull = false;                                // PullEvents; else a push session that generates in start_stream
    std::vector<std::vector<float>> chunks;           // each event's audio_output (an empty one is an empty buffer)
    std::optional<std::vector<float>> final_audio;    // finish_stream()'s (run()'s offline) audio_output; none: absent
    std::string throw_in;                             // "start", "finish" or "run": throws std::runtime_error there
};

class FakeStream final : public rt::IStreamingVoiceTaskSession {
public:
    explicit FakeStream(Script s) : s_(std::move(s)) {}
    std::string family() const override { return "fake"; }
    rt::VoiceTaskKind task_kind() const override { return rt::VoiceTaskKind::Tts; }
    rt::RunMode run_mode() const override { return rt::RunMode::Streaming; }
    void prepare(const rt::SessionPreparationRequest &) override { ++prepared; }
    rt::StreamingPolicy streaming_policy() const override {
        rt::StreamingPolicy p;
        p.input = rt::StreamingInputKind::None;
        p.output = s_.pull ? rt::StreamingOutputKind::PullEvents : rt::StreamingOutputKind::FinalResult;
        return p;
    }
    void set_stream_event_sink(rt::StreamEventCallback sink) override { sink_ = std::move(sink); }
    void start_stream(const rt::TaskRequest &) override {
        next_ = 0;
        if (s_.throw_in == "start") throw std::runtime_error("the decoder blew up");
        if (!s_.pull && sink_)
            for (const auto &c : s_.chunks) sink_(event(c));
    }
    std::optional<rt::StreamEvent> next_stream_event() override {
        if (!s_.pull || next_ >= s_.chunks.size()) return std::nullopt;
        return event(s_.chunks[next_++]);
    }
    rt::TaskResult finish_stream() override {
        if (s_.throw_in == "finish") throw std::runtime_error("the decoder blew up");
        rt::TaskResult r;
        if (s_.final_audio) r.audio_output = buffer(*s_.final_audio);
        return r;
    }
    void reset() override { ++resets; }
    rt::StreamEvent process_audio_chunk(const rt::AudioChunk &) override { return {}; }
    rt::TaskResult finalize() override { return {}; }

    int prepared = 0, resets = 0;

private:
    static rt::StreamEvent event(const std::vector<float> &samples) {
        rt::StreamEvent e;
        e.audio_output = buffer(samples);
        return e;
    }
    Script s_;
    rt::StreamEventCallback sink_;
    size_t next_ = 0;
};

class FakeOffline final : public rt::IOfflineVoiceTaskSession {
public:
    explicit FakeOffline(Script s) : s_(std::move(s)) {}
    std::string family() const override { return "fake"; }
    rt::VoiceTaskKind task_kind() const override { return rt::VoiceTaskKind::Tts; }
    rt::RunMode run_mode() const override { return rt::RunMode::Offline; }
    void prepare(const rt::SessionPreparationRequest &) override {}
    rt::TaskResult run(const rt::TaskRequest &) override {
        if (s_.throw_in == "run") throw std::runtime_error("the decoder blew up");
        rt::TaskResult r;
        if (s_.final_audio) r.audio_output = buffer(*s_.final_audio);
        return r;
    }

private:
    Script s_;
};

struct Got {
    int calls = 0;
    size_t samples = 0;
    int stop_after = -1;   // the callback returns false on this call (0-based); -1: never
};
static bool collect(const float *, size_t n, int32_t, int32_t, void *user) {
    auto *g = static_cast<Got *>(user);
    g->samples += n;
    return g->calls++ != g->stop_after;
}

static SynthOutcome stream(Script s, Got &got, int *resets = nullptr) {
    FakeStream session(std::move(s));
    const SynthOutcome out = synth_streaming(session, rt::TaskRequest{}, collect, &got);
    if (resets) *resets = session.resets;
    return out;
}
static SynthOutcome offline(Script s, Got &got) {
    FakeOffline session(std::move(s));
    return synth_offline(session, rt::TaskRequest{}, collect, &got);
}

static const std::vector<float> kChunk(480, 0.25f);

// A streamed request that produces no audio is an error, as an offline one is (native 1.5.1): no chunk and no final audio
// (or only empty buffers, which are never handed on) used to come back SK_OK with nothing delivered.
static void no_audio() {
    Got g;
    SynthOutcome o = offline(Script{}, g);
    EXPECT(o.status == SK_ERR_BACKEND && o.error == "sk_tts_synth: no audio produced" && g.calls == 0,
           "offline: a run with no audio is SK_ERR_BACKEND, no audio produced");
    for (const bool pull : {true, false}) {
        const char *how = pull ? "a pull session" : "a push session";
        Script none;
        none.pull = pull;
        Got sg;
        int resets = 0;
        o = stream(none, sg, &resets);
        if (o.status != SK_ERR_BACKEND || o.error != "sk_tts_synth: no audio produced" || sg.calls != 0 || resets != 1) {
            std::printf("FAIL no_audio: %s with no chunk and no final audio: status %d '%s', %d calls, %d resets\n", how,
                        o.status, o.error.c_str(), sg.calls, resets);
            ++failures;
        }
        Script empties = none;
        empties.chunks = {{}, {}};
        empties.final_audio = std::vector<float>{};
        Got eg;
        o = stream(empties, eg);
        if (o.status != SK_ERR_BACKEND || o.error != "sk_tts_synth: no audio produced" || eg.calls != 0) {
            std::printf("FAIL no_audio: %s with only empty buffers: status %d '%s', %d calls\n", how, o.status, o.error.c_str(),
                        eg.calls);
            ++failures;
        }
    }
}

// What already worked keeps working.
static void delivered() {
    for (const bool pull : {true, false}) {
        Script s;
        s.pull = pull;
        s.chunks = {kChunk, {}, kChunk};
        s.final_audio = kChunk;   // not delivered: chunks came
        Got g;
        int resets = 0;
        const SynthOutcome o = stream(s, g, &resets);
        EXPECT(o.status == SK_OK && o.error.empty() && g.calls == 2 && g.samples == 2 * kChunk.size() && resets == 1,
               "chunks: each non-empty one delivered, the final result not, SK_OK, the session reset");

        Script final_only;
        final_only.pull = pull;
        final_only.final_audio = kChunk;
        Got fg;
        const SynthOutcome f = stream(final_only, fg);
        EXPECT(f.status == SK_OK && fg.calls == 1 && fg.samples == kChunk.size(), "a family that emits only its final result delivers it once");

        Script cancel = s;
        Got cg;
        cg.stop_after = 0;
        const SynthOutcome c = stream(cancel, cg);
        EXPECT(c.status == SK_ERR_CANCELLED && c.error == "sk_tts_synth: cancelled" && cg.calls == 1, "cancelled at the first chunk");

        Script thrown = s;
        thrown.throw_in = "finish";
        Got tg;
        resets = 0;
        const SynthOutcome t = stream(thrown, tg, &resets);
        EXPECT(t.status == SK_ERR_BACKEND && t.error == "sk_tts_synth: audiocpp: the decoder blew up" && resets == 1,
               "a throw is SK_ERR_BACKEND with audio.cpp's words, and the session is reset");
    }
    Script start;
    start.throw_in = "start";
    Got sg;
    EXPECT(stream(start, sg).status == SK_ERR_BACKEND && sg.calls == 0, "a throw before any chunk is that failure, not no audio");

    Script once;
    once.final_audio = kChunk;
    Got g;
    SynthOutcome o = offline(once, g);
    EXPECT(o.status == SK_OK && g.calls == 1 && g.samples == kChunk.size(), "offline: the whole result once");
    Got cg;
    cg.stop_after = 0;
    o = offline(once, cg);
    EXPECT(o.status == SK_ERR_CANCELLED && o.error == "sk_tts_synth: cancelled", "offline: the callback discards the result");
    Script thrown;
    thrown.throw_in = "run";
    Got tg;
    o = offline(thrown, tg);
    EXPECT(o.status == SK_ERR_BACKEND && o.error == "sk_tts_synth: audiocpp: the decoder blew up", "offline: a throw");

    EXPECT(classify_failure("model path does not exist") == SK_ERR_NOT_FOUND &&
               classify_failure("unknown request option: foo") == SK_ERR_INVALID_ARGUMENT &&
               classify_failure("unsupported speaker x") == SK_ERR_INVALID_ARGUMENT &&
               classify_failure("reference_text is required") == SK_ERR_INVALID_ARGUMENT &&
               classify_failure("ggml compute failed") == SK_ERR_BACKEND,
           "audio.cpp's messages classify as before");
}

int main() {
    no_audio();
    delivered();
    if (failures) { std::printf("test_tts_synth: %d failure(s)\n", failures); return 1; }
    std::printf("test_tts_synth: ok\n");
    return 0;
}
