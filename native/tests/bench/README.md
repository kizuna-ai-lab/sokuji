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
  them), on the reference machine's GPU and CPU, synthesized offline (`mode=1`): the shipped figures were measured
  before speech streamed. Give the speed run the accuracy results (the same `SK_BENCH_RESULTS`).
- **Limits** (owner, 2026-11-29: a stuck cell must never keep the machine busy all night): every cell is stopped after
  `SK_BENCH_CELL_MINUTES` (default 30) and recorded as missing ("timed out"); a CPU cell runs on `SK_BENCH_THREADS`
  threads (default 8). Run long jobs under `nice -n 19`.
- **Seed:** the library draws a random seed for every synthesis unless `SOKUJI_TTS_SEED` fixes one (native/README.md).
  Every cell's process starts with it fixed at the value the results were measured with: 0, or 1 for the S3Gen
  families (`chatterbox`, `kitten_tts2`, `chatterbox_turbo`, which read 0 as "pick a random one"). So a cell repeats
  itself, and a cancel cell's runs compare.
- **Parallel cells:** `--jobs N` measures N accuracy cells (card × precision × language) at once, each in its own
  process with its own copy of the model; results are saved as each one finishes, so a resumed run still redoes only
  what is missing. On GB10 (128 GB) `--jobs 4` keeps the GPU busy. Speed runs ignore it: timings must not overlap.
- `results.json` keeps every cell, including why a cell is missing. `src/lib/local-inference/native/ttsBenchmarks.json`
  is rendered from it in Handy's catalog format (`handy_schema.py`). Review both diffs like code.

## Streaming (design `docs/superpowers/specs/2026-11-30-tts-streaming-design.md` §5.6)

The grades the app shows stay the offline ones: `render` reads only `accuracy` and `performance`, never the sections
below, which are evidence for the release report.

- **`--mode offline|streaming`** on `accuracy` names the way the speech handle is loaded (`tts_load(mode=1|2)`).
  `offline`, the default, keeps the shipped grades' meaning (they were taken before speech streamed). `streaming`
  runs on streaming cards only (`--cards streaming` is all of them), scores the first `--n` of the 20 graded sentences
  (so it compares with the offline grade on the same text), and keeps its cells apart under
  `accuracy_streaming[lang]`, each with `mode: "streaming"`. Its `--langs` are the ones a card speaks, else its first
  language. Each cell also stores its chunk trace, with every sentence's characters and audio length, under
  `"<card>@<quant>/accuracy-<lang>"` in the traces file. A resumed run redoes a cell measured in the other mode (a
  cell without a mode was offline).
- **`latency --cards <ids|streaming> --device cpu|vulkan [--k 20]`** times each card's default precision in the
  language it is timed in (English when it speaks it, else its first): `--k` single FLEURS sentences of 60-150
  characters, once streamed (`mode=2`) and once offline (`mode=1`), each in its own process, after a warm-up
  (`'Hello.'`). The streamed run first takes the rtf the app takes at load (`measureRtfTts`'s sentence, wall ÷
  audio), then records when each chunk arrived and how long it is. On the CPU it skips a card with no CPU
  deployment. `results[card@quant].latency[cpu|accelerated]` holds the medians of the time to first audio, wall
  times, audio length, chunk count, the stall-free start (the latest start that never runs dry) and the stalls if
  each chunk played on arrival (the app's clip queue), the chunk lengths (min, median, max) and the slowdown (median of
  streamed ÷ offline wall). A dead cell is `{missing: …}` and is flagged. Like speed, it times what the app does: a
  CPU cell gets the library's own thread count, not `SK_BENCH_THREADS` (batch-2 ruling). So latency runs only on
  BigBlack, at `nice -n 19`, one cell at a time, each under `SK_BENCH_CELL_MINUTES`. It does not resume: rerun a
  killed run with the remaining `--cards`.
- **Traces:** `latency-traces.json` beside `results.json` (a side run's: `<stem>.latency-traces.json` beside its own
  file), keyed `"<card>@<quant>/<tier>"`, each `{family, lang, rtf_load, sentences: [{text, wall_ms, offline_wall_ms,
  chunks: [[t_ms, d_ms], …]}]}`, one sentence per line. `t_ms` is from the synth start.
- **`cancel --cards <ids|streaming> --device cpu`** runs one cell per card in streaming mode, every synth of
  `long_text(lang)` (FLEURS sentences joined to at least 330 characters, so text-chunk families make two chunks): a
  discarded warm-up (a fresh handle's first run may differ from later ones: MOSS-TTS-Nano's does), runs A1 and A2, a
  synth cancelled at its first chunk (`on_chunk` returns `False`; it must raise status -5), then run B. It records
  `results[card@quant].cancel.cpu = {repeatable, same, max_diff, samples, repeat_max_diff, repeat_samples, cancel_ms,
  chunks_before}`: `repeatable` is true when A1 and A2 match sample for sample (`repeat_*`); `same` is true when B
  matches A2 (`max_diff`, `samples`), and `null` when the card is not repeatable, since equality then cannot judge the
  cancel. A cell from before the repeat runs has no `repeatable` and compared B with the first run. Never reaches the
  rendered catalog. A CPU cancel cell runs on `SK_BENCH_THREADS` (default 8), not the library's own count, so
  `cancel_ms` is not an app-timing figure.
- **Seam captures:** a streaming latency cell keeps its first sentence's raw chunks in
  `~/.cache/sokuji-native-tests/bench/seams/<card>@<quant>.<tier>.f32` (+ `.json` with `{rate, channels, frames}`).
  `SOKUJI_NATIVE_NODE=native/build/cpu/stage/<addon>.node npx tsx scripts/tts-bench/seams.ts [captures dir]` rates every
  join (the jump at the join over the median jump within 10 ms either side) at the native rate, with each chunk resampled
  alone, and with one stateful `Resampler`, and writes `{max, median}` per signal to `seams.json` here, keyed
  `"<card>@<quant>/<tier>"`. A ratio near 1 is a smooth join; a high `perChunk` against a low `stateful` shows per-chunk
  resampling is what makes the clicks. A step at a join inside a flat window has no finite ratio: it is written as the
  string `"Infinity"` (JSON has no Infinity, and `null` would read as missing data).
- **`report-streaming`** prints each card's latency and cancel cell per tier and its streaming error per language against
  the offline grade: streaming is worse when its error is above the offline grade's upper bound (`ciUpper`; a grade from
  before cells kept it mirrors `ciLower` about the error). Each accuracy line names both sample sizes (`n`): the design's
  streaming runs score 5 sentences against a 20-sentence offline interval, so a borderline line is worth a re-run at
  `--n 20`. A cancel line is `ok` only when the run after the cancel is the same audio. Lines that need the owner's eye
  end in `FLAG`: worse, missing, no offline grade to compare with, or a cancel that differs or could not be judged (a
  card that does not repeat itself).
- **`merge --from <side results.json>`** brings a side run's `latency`, `cancel`, `accuracy_streaming` and speed
  (`performance`) cells (the side wins a tier or language both have; tiers only this file has stay) and their traces
  into this run's files; its grades stay its own. A side run that brings speeds must carry a `_machine`. When this file
  already holds speeds (for cards the catalog still lists), the two `_machine` labels must match, otherwise the merge
  fails, naming both machines, and writes nothing. A file with no such speeds takes the side's label.
  `--from` may not be this run's own results file.
- **A side run starts from an empty results file** (`SK_BENCH_RESULTS` pointing at a new path), never a copy of the main
  one: a side run once started from a copy, and merging it back overwrote newer main cells and traces with stale ones.
  Run on another machine, it times each card's default precision (`speed_quants` falls back to it when nothing is graded).
- **Soniox's codes:** a card lists Filipino as `fil`; Soniox takes `tl`, so the harness sends `tl` (`SONIOX_CODE`).

## Running

```sh
python3 -m venv ~/.cache/sokuji-native-tests/bench-venv
~/.cache/sokuji-native-tests/bench-venv/bin/pip install jiwer whisper-normalizer numpy soundfile pytest
export SOKUJI_NATIVE_DIR=$PWD/native/build/<build>/stage      # cmake --install … --component sokuji
PY=~/.cache/sokuji-native-tests/bench-venv/bin/python
$PY native/tests/bench/tts_bench.py accuracy --cards all --precisions all --n 20 --device vulkan
$PY native/tests/bench/tts_bench.py speed --cards all --machine <reference machine> --device vulkan
$PY native/tests/bench/tts_bench.py speed --cards all --machine <reference machine> --device cpu
$PY native/tests/bench/tts_bench.py accuracy --mode streaming --cards streaming --precisions default --n 5 --langs en,zh,ja --device vulkan --recognizer soniox
$PY native/tests/bench/tts_bench.py report-streaming
SK_BENCH_RESULTS=~/side/results.json $PY native/tests/bench/tts_bench.py latency --cards streaming --device vulkan --k 20
$PY native/tests/bench/tts_bench.py merge --from ~/side/results.json    # + ~/side/results.latency-traces.json
$PY -m pytest native/tests/bench -q                            # the harness's own tests; no model needed
```

Speed on another machine (the reference machine need not have Node or a native build tree): check out the branch,
unpack CI's `sokuji-native-archive-<sku>` and point `SOKUJI_NATIVE_DIR` at it, write the card list here with
`npx tsx scripts/tts-catalog/dump-cards.ts > cards.json` and point `SK_BENCH_CARDS` at the copy, and put
transcribe.cpp's `samples/jfk.wav` (the clip cloning families speak with) at
`native/build/<any>/_deps/transcribe-src/samples/jfk.wav`, and `node_modules/@handy-computer/models/catalog.json`
(the renderer copies its methodology into the results file; without it a fresh checkout cannot save results at all).
Only `test_write_catalog_loads_in_handys_code` needs Node; it fails there and is checked where the results are rendered.

Each (card, precision, language) cell runs in its own process, so an abort loses only that cell. Results are saved
after every cell, and a restarted run measures only the cells not yet scored at the same `--n` on the same `--device`, so a killed run
resumes where it stopped. Runs take hours: start them as background jobs that outlive the shell (`raft proc start`). Model files and
FLEURS text are cached under `~/.cache/sokuji-native-tests/`. A family that needs a reference clip clones
`samples/jfk.wav`. A family with built-in voices uses its first one, as the app does.
