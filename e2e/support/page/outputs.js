// Runs in the app's page, before any of its scripts (Playwright addInitScript).
// Plain JavaScript, as mic.js is.
//
// The loudest sound the page has sent to each of its audio outputs, whatever
// device they play on: everything connected to a context's destination, and
// every stream an <audio> element plays (the virtual microphone's is one).
// `window.__e2eOutputs()` answers [{ sink, peak }], `peak` from 0 to 1, since
// the page was loaded.
(() => {
  if (window.__e2eOutputs) return;
  const taps = [];
  const connect = AudioNode.prototype.connect;
  const tap = (ctx, node, output, sink) => {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 32768;
    if (output === undefined) connect.call(node, analyser); else connect.call(node, analyser, output);
    taps.push({ analyser, sink, peak: 0, samples: new Float32Array(32768) });
  };
  AudioNode.prototype.connect = function (to, output, input) {
    if (to instanceof AudioDestinationNode) tap(this.context, this, output, () => `context:${this.context.sinkId ?? ''}`);
    return connect.apply(this, arguments);
  };
  const play = HTMLMediaElement.prototype.play;
  const seen = new WeakSet();
  HTMLMediaElement.prototype.play = function () {
    const stream = this.srcObject;
    if (stream instanceof MediaStream && !seen.has(stream) && stream.getAudioTracks().length > 0) {
      seen.add(stream);
      const ctx = new AudioContext();
      tap(ctx, ctx.createMediaStreamSource(stream), undefined, () => `element:${this.sinkId}`);
    }
    return play.apply(this, arguments);
  };
  const look = () => {
    for (const t of taps) {
      t.analyser.getFloatTimeDomainData(t.samples);
      for (const s of t.samples) t.peak = Math.max(t.peak, Math.abs(s));
    }
  };
  // The analyser keeps 0.68 s at 48 kHz: looked at more often than that, nothing is missed.
  setInterval(look, 300);
  window.__e2eOutputs = () => { look(); return taps.map(({ sink, peak }) => ({ sink: sink(), peak })); };
})();
