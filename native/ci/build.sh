#!/usr/bin/env bash
# One build, used by CI and by developers. Usage: native/ci/build.sh <none|vulkan|metal> <platform-tag>
# The platform tag (e.g. manylinux_2_35_x86_64) names the Linux glibc / libstdc++ floor check_linux_deps.py
# enforces on the staged libraries and the app archive; it is ignored elsewhere.
set -euo pipefail
LANE="${1:?lane: none|vulkan|metal}"
PLAT="${2:?platform tag, e.g. manylinux_2_35_x86_64}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PYTHON="${PYTHON:-python3}"
# Lane `none` reuses the pre-existing `build/cpu` tree (the developer default from before
# this script existed) instead of building a fresh `build/none` from scratch — ggml plus
# all three engines takes ~30 minutes. CI lane names stay as-is (build/vulkan, build/metal).
BUILD="$ROOT/build/$( [ "$LANE" = none ] && echo cpu || echo "$LANE" )"
JOBS="$(nproc 2>/dev/null || sysctl -n hw.ncpu)"
# Compile through ccache when it is installed (CI installs it and keeps its directory in the GitHub cache, task #219):
# a build whose engine pins did not move then reuses the last run's objects. Without ccache both launchers are set to
# empty: CMake keeps a -D launcher in a reused tree's cache, so a tree first configured with ccache would otherwise keep
# calling a ccache that is gone.
LAUNCHER=(-DCMAKE_C_COMPILER_LAUNCHER= -DCMAKE_CXX_COMPILER_LAUNCHER=)
CCACHE=0
if command -v ccache >/dev/null 2>&1; then
    CCACHE=1
    LAUNCHER=(-DCMAKE_C_COMPILER_LAUNCHER=ccache -DCMAKE_CXX_COMPILER_LAUNCHER=ccache)
    ccache --zero-stats >/dev/null 2>&1 || true
fi

cmake -S "$ROOT" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release -DSOKUJI_GPU="$LANE" ${LAUNCHER[@]+"${LAUNCHER[@]}"}
cmake --build "$BUILD" -j"$JOBS"
if [ "$CCACHE" = 1 ]; then ccache --show-stats || true; fi
ctest --test-dir "$BUILD" --output-on-failure
# Op recordings (spec A §3.2, README's "Bumping a pin" checklist): re-record every family
# whose SK_TEST_* model is present and diff against the shipped src/ops/*.ops. Always its own
# CPU-only build/record tree (SOKUJI_GPU=none) regardless of this script's own LANE: the
# asr/translate recordings are backend-agnostic and gate here; the TTS recordings were taken
# on a real GPU (tests/test_ops_coverage.cpp's F2 note, spec A §3.2's host=1 rule — audio.cpp
# builds a different graph on a host backend) and are checked on the fleet via a
# build/record-vk tree, so this tree prints SKIPPED for them.
#
# This is a SECOND full configure+build of ggml and all three engines (~30 min a lane), so it
# only runs when it can actually check something: test_ops_coverage hard-requires
# SK_TEST_TTS_SUPERTONIC_DIR once any model is present (rc 1, not a skip — the clone-only
# families' reference clip comes from it), and the variable doubles as the "is the test cache
# populated at all" probe, so an unset one means the whole tree would be built to prove nothing.
# SOKUJI_BUILD_RECORD=0 forces it off even when the models are present.
RECORD_BUILD="$ROOT/build/record"
if [ -z "${SK_TEST_TTS_SUPERTONIC_DIR:-}" ]; then
    echo "ci/build.sh: skipping the op-recording drift gate — SK_TEST_TTS_SUPERTONIC_DIR is not set (no cached TTS models)."
elif [ "${SOKUJI_BUILD_RECORD:-1}" = "0" ]; then
    echo "ci/build.sh: skipping the op-recording drift gate — SOKUJI_BUILD_RECORD=0."
else
    cmake -S "$ROOT" -B "$RECORD_BUILD" -DCMAKE_BUILD_TYPE=Release -DSOKUJI_GPU=none -DSOKUJI_RECORD_OPS=ON ${LAUNCHER[@]+"${LAUNCHER[@]}"}
    cmake --build "$RECORD_BUILD" -j"$JOBS"
    ctest --test-dir "$RECORD_BUILD" -R test_ops_coverage --output-on-failure
fi
# A fresh stage per run. python/sokuji_native/_native and python/build are what the Python wheel
# was made from until native-v1.4.0 (the app has not used a wheel since the Node addon replaced the
# sidecar); a checkout that still has them gets them cleared too, so nothing reads a stale copy.
rm -rf "$BUILD/stage" "$ROOT/python/sokuji_native/_native" "$ROOT/python/build" "$ROOT/python/dist"
# Only the sokuji component: the fetched upstreams carry their own install() rules
# (headers, static libs, cmake configs) in the default component, which must not run.
cmake --install "$BUILD" --prefix "$BUILD/stage" --component sokuji
# One shared ggml, nothing duplicated (jiangzhuo's bundle-size rule): checked on the
# UNSTRIPPED stage, since a statically linked second copy vanishes from a stripped .so's
# dynamic symbol table. With the lane it also requires the lane's runtime modules
# (CPU backend, and the Vulkan/Metal module), which no DT_NEEDED check and no GPU-less CI
# runner would notice missing. Linux + macOS; build.ps1 is not gated.
"$PYTHON" "$ROOT/ci/check_single_ggml.py" "$BUILD/stage" "$LANE"
if command -v strip >/dev/null && [ "$(uname -s)" != "Darwin" ]; then
    find "$BUILD/stage" -name '*.so*' -exec strip --strip-unneeded {} +
fi
# Linux: the manylinux tag promises a glibc floor and no stray runtime dependencies;
# check both on the staged tree (see the script's docstring for why not auditwheel).
if [ "$(uname -s)" = "Linux" ]; then
    "$PYTHON" "$ROOT/ci/check_linux_deps.py" "$BUILD/stage" "$PLAT"
fi
# The binding's own tests, against the SOURCE package (PYTHONPATH) and this stage — not
# against whatever sokuji_native happens to be installed in this interpreter.
# zstandard: make_app_archive.py and its test (tests/test_make_app_archive.py).
"$PYTHON" -m pip install -q pytest numpy soundfile zstandard
# The stage must report the lane that was asked for: a GPU backend that quietly failed to build would
# otherwise ship as a CPU-only archive under a Vulkan/Metal name. Asked through the Python binding from
# the source tree, on this stage (after the pip install above: the binding imports numpy).
case "$LANE" in
    none)   WANT_LANE=cpu ;;
    vulkan) WANT_LANE=cpu-vulkan ;;
    metal)  WANT_LANE=metal ;;
    *)      echo "unknown lane: $LANE"; exit 1 ;;
esac
PYTHONPATH="$ROOT/python" SOKUJI_NATIVE_DIR="$BUILD/stage" "$PYTHON" -c "import sys, sokuji_native as s; s.init(); ev = s.engine_versions(); lane = ev['lane']; assert lane == sys.argv[1], ('built lane', lane, 'wanted', sys.argv[1]); print(s.version(), ev, [(d.kind, d.description) for d in s.devices()])" "$WANT_LANE"
export SK_TEST_SAMPLE_WAV="$BUILD/_deps/transcribe-src/samples/jfk.wav"
# -s: keep pytest from capturing stderr — a GGML_ASSERT abort otherwise dies with
# its message trapped in the capture buffer, unrecoverable from the CI log.
# -rs: print the REASON for every skip. Most of this suite's coverage is opt-in on a
# model dir or a device being present, so "N skipped" alone cannot distinguish "this
# runner has no Vulkan device" from "the model cache silently missed" from "the Metal
# lane hit its paravirtual GPU" — all three are expected on some lane, and only the
# reasons say which one actually happened.
PYTHONPATH="$ROOT/python" SOKUJI_NATIVE_DIR="$BUILD/stage" "$PYTHON" -m pytest "$ROOT/python/tests" "$ROOT/tests/parity" "$ROOT/tests/test_make_app_archive.py" "$ROOT/tests/test_vendored_tree.py" -q -s -rs
# The app archive: the same stage plus the Node addon and NOTICES.txt, packed as
# sokuji-native-<sku>-v<version>.tar.zst for the app to unpack (make_app_archive.py's docstring
# has the layout). Only when SOKUJI_SKU names the platform (CI sets it from the matrix), so a
# developer's build.sh run makes no archive unless asked. Its own stage: the test stage stays as is.
# The addon itself was already tested by ctest (test_node_addon) against the build tree; the
# workflow loads the unpacked archive under Electron.
if [ -n "${SOKUJI_SKU:-}" ]; then
    APP_STAGE="$BUILD/app-stage"
    ARCHIVE_DIR="$ROOT/build/archive"
    APP_VERSION="$(sed -nE 's/^project\(sokuji_native VERSION ([0-9.]+).*/\1/p' "$ROOT/CMakeLists.txt")"
    [ -n "$APP_VERSION" ] || { echo "ci/build.sh: cannot read the project version from CMakeLists.txt"; exit 1; }
    rm -rf "$APP_STAGE"
    cmake --install "$BUILD" --prefix "$APP_STAGE" --component sokuji
    cmake --install "$BUILD" --prefix "$APP_STAGE" --component sokuji_node
    if command -v strip >/dev/null && [ "$(uname -s)" != "Darwin" ]; then
        find "$APP_STAGE" \( -name '*.so*' -o -name '*.node' \) -exec strip --strip-unneeded {} +
    fi
    # The addon is held to the same glibc / libstdc++ floor as the libraries.
    if [ "$(uname -s)" = "Linux" ]; then
        "$PYTHON" "$ROOT/ci/check_linux_deps.py" "$APP_STAGE" "$PLAT"
    fi
    "$PYTHON" "$ROOT/ci/make_app_archive.py" "$APP_STAGE" "$SOKUJI_SKU" "$APP_VERSION" "$ARCHIVE_DIR"
    ls -la "$ARCHIVE_DIR"
fi
