// Speaker labels. Needs SK_TEST_DIAR_GGUF (Nemotron-3-Diarization Q8_0); skips (exit 77) without.
#undef NDEBUG
#include <algorithm>
#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <set>
#include <string>
#include <vector>
#include "sokuji_native.h"
#include "wav.h"

struct Turn { int64_t t0, t1; int32_t speaker; };

static std::vector<Turn> copy(const sk_diar_update &u) {
    std::vector<Turn> out;
    for (int32_t i = 0; i < u.n_turns; ++i) out.push_back({u.turns[i].t0_ms, u.turns[i].t1_ms, u.turns[i].speaker});
    return out;
}

int main(int argc, char **argv) {
    const char *gguf = std::getenv("SK_TEST_DIAR_GGUF");
    if (!gguf || !*gguf) { std::printf("test_diar: SK_TEST_DIAR_GGUF not set, skipping\n"); return 77; }

    sk_diar_model *m = nullptr;
    assert(sk_diar_load(gguf, nullptr, &m) == SK_ERR_NOT_INITIALISED && m == nullptr);
    sk_init_options opts = {};
    opts.abi_version = SK_ABI_VERSION;
    opts.n_threads = 4;
    opts.module_dir = argc > 1 ? argv[1] : ".";
    assert(sk_init(&opts) == SK_OK);

    sk_device devs[8];
    const int n = sk_devices(devs, 8);
    const sk_device *cpu = nullptr;
    for (int i = 0; i < n; ++i) if (devs[i].kind == SK_DEVICE_CPU) cpu = &devs[i];
    assert(cpu != nullptr);

    assert(sk_diar_load("/nonexistent/model.gguf", cpu, &m) == SK_ERR_NOT_FOUND && m == nullptr);
    if (const char *asr = std::getenv("SK_TEST_ASR_GGUF")) {   // a model of another role is refused
        assert(sk_diar_load(asr, cpu, &m) == SK_ERR_INVALID_ARGUMENT && m == nullptr);
    }
    assert(sk_diar_load(gguf, cpu, &m) == SK_OK);
    sk_diar_info info = {};
    assert(sk_diar_get_info(m, &info) == SK_OK && info.sample_rate == 16000 && info.max_speakers == 8);

    const std::vector<float> one = read_wav_16k_mono(SK_TEST_SAMPLE_WAV);
    const std::string dir = std::string(SK_TEST_SAMPLE_WAV).substr(0, std::string(SK_TEST_SAMPLE_WAV).rfind('/'));
    std::vector<float> many = read_wav_16k_mono((dir + "/nemotron3-diar-8spk-mix.wav").c_str());
    many.resize(40 * 16000);   // enough for several speakers; the whole mix takes over a minute

    // Two streams interleaved on one model: each numbers its own speakers.
    sk_diar_stream *a = nullptr, *b = nullptr;
    assert(sk_diar_stream_open(m, &a) == SK_OK && sk_diar_stream_open(m, &b) == SK_OK);
    sk_diar_update u = {};
    assert(sk_diar_stream_feed(a, nullptr, 0, 0, &u) == SK_OK && u.processed_ms == 0 && u.n_turns == 0);
    std::vector<Turn> ta, tb;
    int64_t pa = 0, pb = 0;
    const size_t step = 1600;
    for (size_t at = 0; at < std::max(one.size(), many.size()); at += step) {
        if (at < one.size()) {
            assert(sk_diar_stream_feed(a, one.data() + at, std::min(step, one.size() - at), 0, &u) == SK_OK);
            assert(u.processed_ms >= pa);
            pa = u.processed_ms;
            ta = copy(u);
        }
        if (at < many.size()) {
            assert(sk_diar_stream_feed(b, many.data() + at, std::min(step, many.size() - at), 0, &u) == SK_OK);
            // What was final stays: a closed turn never changes.
            const std::vector<Turn> now = copy(u);
            for (const Turn &t : tb) {
                if (t.t1 >= pb) continue;
                assert(std::any_of(now.begin(), now.end(), [&](const Turn &x) { return x.t0 == t.t0 && x.t1 == t.t1 && x.speaker == t.speaker; }));
            }
            assert(std::is_sorted(now.begin(), now.end(), [](const Turn &x, const Turn &y) { return x.t0 < y.t0; }));
            pb = u.processed_ms;
            tb = now;
        }
    }
    const int64_t ms_a = static_cast<int64_t>(one.size() / 16), ms_b = static_cast<int64_t>(many.size() / 16);
    assert(ms_a - pa < 2000 && ms_b - pb < 2000);             // the low-latency operating point
    std::set<int32_t> sa, sb;
    for (const Turn &t : ta) sa.insert(t.speaker);
    for (const Turn &t : tb) sb.insert(t.speaker);
    std::printf("test_diar: %zu speaker(s) in jfk, %zu in the mix; behind %lld / %lld ms\n", sa.size(), sb.size(),
                static_cast<long long>(ms_a - pa), static_cast<long long>(ms_b - pb));
    assert(sa == std::set<int32_t>{1});
    assert(sb.size() >= 3 && *sb.begin() == 1 && *sb.rbegin() == static_cast<int32_t>(sb.size()));

    // since_ms leaves out the turns that ended by then.
    const int64_t since = pb / 2;
    assert(sk_diar_stream_feed(b, nullptr, 0, since, &u) == SK_OK);
    size_t expect = 0;
    for (const Turn &t : tb) expect += t.t1 > since;
    assert(static_cast<size_t>(u.n_turns) == expect && expect < tb.size());

    assert(sk_diar_stream_feed(nullptr, one.data(), 1, 0, &u) == SK_ERR_INVALID_ARGUMENT);
    assert(std::strstr(sk_last_error(), "sk_diar_stream_feed") != nullptr);
    sk_diar_stream_close(a);
    sk_diar_stream_close(b);
    sk_diar_stream_close(nullptr);
    sk_diar_unload(m);
    sk_diar_unload(nullptr);
    std::printf("test_diar: ok\n");
    return 0;
}
