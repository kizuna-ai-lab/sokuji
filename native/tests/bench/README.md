# Speech-model measurements

Grades every speech card the way Handy grades recognizers (spec
`docs/superpowers/specs/2026-11-28-audiocpp-tts-families-design.md` §8). Speech cards then show the same A–F grades,
speed meter and Recommended/Faster picks as recognition cards, computed by `@handy-computer/models`' own code.

- **Accuracy, per language and precision:** a fixed sample of FLEURS test sentences (`fleurs.py`) is synthesized. The
  sample is the same for every model. The audio is transcribed back by the recognizer Handy grades most accurate for
  that language (`recognizers.json`, written by `npx tsx scripts/tts-catalog/recognizers.ts`). It is scored with
  transcribe.cpp's own `scripts/wer/score.py`: its normaliser, WER or CER by language, and a bootstrap CI. The error
  includes the recognizer's own error, which is the same for every speech model in that language.
- **Or Soniox** (`--recognizer soniox`, owner's request 2026-11-28): Soniox's async model `stt-async-v6` transcribes
  every language it knows (one recognizer for all). It has no Burmese, Khmer or Lao (Handy's recognizer scores those)
  and no Cantonese, which stays unmeasured (its Chinese gave a correct Cantonese model 52 %). The key is
  read from `SONIOX_API_KEY` or the file `SK_BENCH_SONIOX_KEY_FILE` names (default `~/.config/eval-keys/soniox-key`);
  each clip is deleted from Soniox after it is read. A cell records its recognizer, and a resumed run redoes a cell
  scored by the other one.
- **Speed:** about 30 s of speech, warm, at every precision the card was graded at (the one it recommends is among
  them), on the reference machine's GPU and CPU. Give the speed run the accuracy results (the same `SK_BENCH_RESULTS`).
- **Limits** (owner, 2026-11-29: a stuck cell must never keep the machine busy all night): every cell is stopped after
  `SK_BENCH_CELL_MINUTES` (default 30) and recorded as missing ("timed out"); a CPU cell runs on `SK_BENCH_THREADS`
  threads (default 8). Run long jobs under `nice -n 19`.
- **Parallel cells:** `--jobs N` measures N accuracy cells (card × precision × language) at once, each in its own
  process with its own copy of the model; results are saved as each one finishes, so a resumed run still redoes only
  what is missing. On GB10 (128 GB) `--jobs 4` keeps the GPU busy. Speed runs ignore it: timings must not overlap.
- `results.json` keeps every cell, including why a cell is missing. `src/lib/local-inference/native/ttsBenchmarks.json`
  is rendered from it in Handy's catalog format (`handy_schema.py`). Review both diffs like code.

## Running

```sh
python3 -m venv ~/.cache/sokuji-native-tests/bench-venv
~/.cache/sokuji-native-tests/bench-venv/bin/pip install jiwer whisper-normalizer numpy soundfile pytest
export SOKUJI_NATIVE_DIR=$PWD/native/build/<build>/stage      # cmake --install … --component sokuji
PY=~/.cache/sokuji-native-tests/bench-venv/bin/python
$PY native/tests/bench/tts_bench.py accuracy --cards all --precisions all --n 20 --device vulkan
$PY native/tests/bench/tts_bench.py speed --cards all --machine <reference machine> --device vulkan
$PY native/tests/bench/tts_bench.py speed --cards all --machine <reference machine> --device cpu
$PY -m pytest native/tests/bench -q                            # the harness's own tests; no model needed
```

Speed on another machine (the reference machine need not have Node or a native build tree): check out the branch,
unpack CI's `sokuji-native-archive-<sku>` and point `SOKUJI_NATIVE_DIR` at it, write the card list here with
`npx tsx scripts/tts-catalog/dump-cards.ts > cards.json` and point `SK_BENCH_CARDS` at the copy, and put
transcribe.cpp's `samples/jfk.wav` (the clip cloning families speak with) at
`native/build/<any>/_deps/transcribe-src/samples/jfk.wav`, and `node_modules/@handy-computer/models/catalog.json`
(the renderer copies its methodology into the results file; without it a fresh checkout cannot save results at all). Only `test_write_catalog_loads_in_handys_code` needs Node;
it fails there and is checked where the results are rendered.

Each (card, precision, language) cell runs in its own process, so an abort loses only that cell. Results are saved
after every cell, and a restarted run measures only the cells not yet scored at the same `--n` on the same `--device`, so a killed run
resumes where it stopped. Runs take hours: start them as background jobs that outlive the shell (`raft proc start`). Model files and
FLEURS text are cached under `~/.cache/sokuji-native-tests/`. A family that needs a reference clip clones
`samples/jfk.wav`. A family with built-in voices uses its first one, as the app does.
