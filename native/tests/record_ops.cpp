/* record_ops <module_dir> <stage> <family> <model-dir-or-gguf> <out.ops> <supertonic-dir> [flash_attn 0|1|2] [tts_mode 0|1]
 * tts_mode 1 records a streaming family's offline graph, keyed <family>.offline (record_common.h, recording_key);
 * 0, the default, its default mode.
 * asr/translate run on the recording device (registered before sk_init); tts runs on the first
 * real NON-CPU device with the audio.cpp shim, because audio.cpp builds a different graph on a
 * host backend (F2). Records ONE forward pass and writes the .ops file.
 * record_ops --merge <out.ops> <a.ops> <b.ops>...  writes the union of one family's checkpoint
 * recordings (fireredtts3 Base + Instruct ship as one tts-fireredtts3.ops; sk_ops_merge). */
#undef NDEBUG
#include <cassert>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include "record_common.h"
#include "sk_ops.h"

static int merge_files(int argc, char **argv) {
    if (argc < 5) { std::fprintf(stderr, "usage: record_ops --merge <out.ops> <a.ops> <b.ops>...\n"); return 2; }
    sk_op_recording all;
    for (int i = 3; i < argc; ++i) {
        std::ifstream f(argv[i]); if (!f) { std::fprintf(stderr, "record_ops: cannot read %s\n", argv[i]); return 1; }
        std::stringstream ss; ss << f.rdbuf(); sk_op_recording r; std::string err;
        if (!sk_ops_parse(ss.str(), r, err)) { std::fprintf(stderr, "record_ops: %s: %s\n", argv[i], err.c_str()); return 1; }
        if (i == 3) { all = r; continue; }
        if (r.stage != all.stage || r.family != all.family || r.recorded_on != all.recorded_on || r.engine != all.engine) {
            std::fprintf(stderr, "record_ops: %s is %s/%s on %s, not %s/%s on %s\n", argv[i], r.stage.c_str(), r.family.c_str(),
                         r.recorded_on.c_str(), all.stage.c_str(), all.family.c_str(), all.recorded_on.c_str());
            return 1;
        }
        sk_ops_merge(all, r);
    }
    std::ofstream(argv[2]) << sk_ops_format(all);
    std::printf("record_ops: %zu nodes -> %s\n", all.nodes.size(), argv[2]);
    return 0;
}

int main(int argc, char **argv) {
    if (argc > 1 && std::strcmp(argv[1], "--merge") == 0) return merge_files(argc, argv);
    if (argc < 7) { std::fprintf(stderr, "usage: record_ops <module_dir> <stage> <family> <model> <out.ops> <supertonic-dir> [flash_attn] [tts_mode]\n"); return 2; }
    const std::string stage = argv[2], family = argv[3], model = argv[4], out = argv[5], supertonic = argv[6];
    const int32_t fa = argc > 7 ? std::atoi(argv[7]) : 0;
    const int32_t tts_mode = argc > 8 ? std::atoi(argv[8]) : SK_TTS_MODE_DEFAULT;
    if (tts_mode != SK_TTS_MODE_DEFAULT && tts_mode != SK_TTS_MODE_OFFLINE) { std::fprintf(stderr, "record_ops: tts_mode is 0 or 1\n"); return 2; }
    sk_record_register_device();                                   // BEFORE sk_init: first call wins
    sk_init_options opts = {}; opts.abi_version = SK_ABI_VERSION; opts.n_threads = 4; opts.module_dir = argv[1];
    assert(sk_init(&opts) == SK_OK);
    sk_device devs[16]; const int n = sk_devices(devs, 16);
    const sk_device *cpu = nullptr, *rec = nullptr;
    for (int i = 0; i < n; ++i) {
        if (devs[i].kind == SK_DEVICE_CPU) cpu = &devs[i];
        if (std::strcmp(devs[i].name, "SKREC0") == 0) rec = &devs[i];
    }
    assert(cpu && rec);
    const sk_device *gpu = tts_record_device(devs, n);
    const sk_device *dev = rec;
    if (stage == "tts") {
        dev = gpu ? gpu : cpu;
        if (!gpu) std::fprintf(stderr, "record_ops: WARNING no non-CPU device — this tts recording is HOST-ONLY and must not be shipped\n");
    }
    std::printf("record_ops: %s/%s on device %s (%s)\n", stage.c_str(), recording_key(stage, family, tts_mode).c_str(), dev->name,
                device_kind_name(dev));
    const int count = record_family(stage, family, model, dev, out, fa, supertonic, tts_mode);
    std::printf("record_ops: %d nodes -> %s\n", count, out.c_str());
    return count > 0 ? 0 : 1;
}
