// Minimal C ABI over Signalsmith Stretch's streaming calls: one mono instance per voice.
#include "signalsmith-stretch/signalsmith-stretch.h"
#include <vector>

namespace {
struct Instance {
	signalsmith::stretch::SignalsmithStretch<float> stretch{1};
	std::vector<float> in, out;
	explicit Instance(int sampleRate) {
		stretch.presetDefault(1, (float)sampleRate);
		stretch.reset();
	}
};
Instance *as(void *s) { return static_cast<Instance *>(s); }
float *grow(std::vector<float> &v, int n) {
	if ((int)v.size() < n) v.resize(n);
	return v.data();
}
} // namespace

extern "C" {
void *sk_new(int sampleRate) { return new Instance(sampleRate); }
void sk_delete(void *s) { delete as(s); }
void sk_reset(void *s) { as(s)->stretch.reset(); }
int sk_input_latency(void *s) { return as(s)->stretch.inputLatency(); }
int sk_output_latency(void *s) { return as(s)->stretch.outputLatency(); }
int sk_output_seek_length(void *s, float rate) { return as(s)->stretch.outputSeekLength(rate); }
float *sk_in(void *s, int n) { return grow(as(s)->in, n); }
float *sk_out(void *s, int n) { return grow(as(s)->out, n); }

void sk_output_seek(void *s, int inLen) {
	Instance *p = as(s);
	float *ip[1] = {p->in.data()};
	p->stretch.outputSeek(ip, inLen);
}

void sk_process(void *s, int inLen, int outLen) {
	Instance *p = as(s);
	float *ip[1] = {p->in.data()};
	float *op[1] = {p->out.data()};
	p->stretch.process(ip, inLen, op, outLen);
}

void sk_flush(void *s, int outLen, float rate) {
	Instance *p = as(s);
	float *op[1] = {p->out.data()};
	p->stretch.flush(op, outLen, rate);
}
}
