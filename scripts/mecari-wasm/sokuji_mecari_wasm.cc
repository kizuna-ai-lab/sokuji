// Sokuji's entry point into Mecari: load an uncompressed readings model and
// return, for a line of text, its tokens with their readings as JSON.
//
//   const m = await createSokujiMecari();
//   const engine = new m.SokujiMecari();
//   const ptr = m.SokujiMecari.allocModel(bytes.length);
//   m.HEAPU8.set(bytes, ptr);
//   engine.loadModel(ptr, bytes.length);  // '' or an error; owns ptr after
//   JSON.parse(engine.analyze(text));     // {tokens:[{s,r,u,m}]} or {error}
#include <emscripten/bind.h>

#include <cstddef>
#include <cstdint>
#include <string>

#include "absl/status/status.h"
#include "absl/strings/str_cat.h"
#include "absl/strings/string_view.h"
#include "mecari/web_demo/mecari_web_demo_core.h"
#include "mecari/web_demo/wasm_icu_init.h"

namespace {

using ::mecari::web_demo::EnsureIcuDataInitialized;
using ::mecari::web_demo::MecariWebDemoEngine;
using ::mecari::web_demo::WebDemoAnalysisResult;
using ::mecari::web_demo::WebDemoPronPart;
using ::mecari::web_demo::WebDemoToken;

constexpr absl::string_view kModelId = "readings";

void AppendJsonString(std::string& out, absl::string_view s) {
  out.push_back('"');
  for (const char c : s) {
    switch (c) {
      case '"': out.append("\\\""); break;
      case '\\': out.append("\\\\"); break;
      case '\n': out.append("\\n"); break;
      case '\r': out.append("\\r"); break;
      case '\t': out.append("\\t"); break;
      default:
        if (static_cast<unsigned char>(c) < 0x20) {
          absl::StrAppend(&out, "\\u00",
                          absl::Hex(static_cast<unsigned char>(c),
                                    absl::kZeroPad2));
        } else {
          out.push_back(c);
        }
    }
  }
  out.push_back('"');
}

std::string ErrorJson(const absl::Status& status) {
  std::string out = "{\"error\":";
  AppendJsonString(out, status.ToString());
  out.push_back('}');
  return out;
}

class SokujiMecari {
 public:
  static uintptr_t AllocModel(size_t size) {
    return reinterpret_cast<uintptr_t>(
        MecariWebDemoEngine::AllocModelBuffer(size));
  }

  static void FreeModel(uintptr_t ptr) {
    MecariWebDemoEngine::FreeModelBuffer(reinterpret_cast<uint8_t*>(ptr));
  }

  // Takes ownership of `ptr` (from allocModel). Returns '' or the error.
  std::string LoadModel(uintptr_t ptr, size_t size) {
    if (absl::Status s = EnsureIcuDataInitialized(); !s.ok()) {
      FreeModel(ptr);
      return s.ToString();
    }
    const absl::Status s = engine_.LoadModelFromOwnedBuffer(
        kModelId, reinterpret_cast<uint8_t*>(ptr), size);
    return s.ok() ? std::string() : s.ToString();
  }

  // {"tokens":[{"s":surface,"r":reading,"u":0|1,"m":0|1}]}: `r` joins the
  // token's pronunciation parts, special ones (∅, *, sil…) left out; `u` is
  // set when the lexicon did not have the token (or Mecari marked it `*`);
  // `m` marks semiotic tokens (numbers, dates, symbols).
  std::string Analyze(const std::string& text) const {
    absl::StatusOr<WebDemoAnalysisResult> result =
        engine_.Analyze(kModelId, text, /*with_viz=*/false);
    if (!result.ok()) return ErrorJson(result.status());
    std::string out = "{\"tokens\":[";
    bool first = true;
    for (const WebDemoToken& token : result->tokens) {
      std::string reading;
      bool unknown = token.is_unknown;
      for (const WebDemoPronPart& part : token.pron_parts) {
        if (part.pronunciation == "*") unknown = true;
        if (MecariWebDemoEngine::IsSpecialPronunciation(part.pronunciation)) {
          continue;
        }
        reading.append(part.pronunciation);
      }
      if (!first) out.push_back(',');
      first = false;
      out.append("{\"s\":");
      AppendJsonString(out, token.surface);
      out.append(",\"r\":");
      AppendJsonString(out, reading);
      absl::StrAppend(&out, ",\"u\":", unknown ? 1 : 0,
                      ",\"m\":", token.is_semiotic ? 1 : 0, "}");
    }
    out.append("]}");
    return out;
  }

 private:
  MecariWebDemoEngine engine_;
};

}  // namespace

EMSCRIPTEN_BINDINGS(SokujiMecari) {
  emscripten::class_<SokujiMecari>("SokujiMecari")
      .constructor<>()
      .class_function("allocModel", &SokujiMecari::AllocModel)
      .class_function("freeModel", &SokujiMecari::FreeModel)
      .function("loadModel", &SokujiMecari::LoadModel)
      .function("analyze", &SokujiMecari::Analyze);
}
