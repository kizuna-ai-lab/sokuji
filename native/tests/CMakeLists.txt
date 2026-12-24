add_executable(test_common test_common.cpp)
target_link_libraries(test_common PRIVATE sokuji_native)
# The speech families this build ships an op recording for, exactly one each (test_common). That is AUDIOCPP_MODELS,
# plus gradium_phonon, which audio.cpp compiles into the pocket_tts target (upstreams.cmake), minus the families that
# cannot run on the recording device, so have no device graph to record (test_ops_coverage skips their cases):
#   inflect_v2: on Vulkan (NVIDIA GB10, every text tried) its duration graph trips ggml-vulkan's
#   GGML_ASSERT(allow_misalign || misalign_bytes == 0): a matrix-vector MUL_MAT whose src1 is a strided view
#   172 bytes into its tensor. It speaks on the CPU.
#   chotu_tts: its engine takes the CPU backend only (chotu_tts/session.cpp:28).
set(SK_TEST_UNRECORDED_TTS inflect_v2 chotu_tts)
set(_sk_recorded_tts ${AUDIOCPP_MODELS})
if("pocket_tts" IN_LIST AUDIOCPP_MODELS)
    list(APPEND _sk_recorded_tts gradium_phonon)
endif()
if(SK_TEST_UNRECORDED_TTS)
    list(REMOVE_ITEM _sk_recorded_tts ${SK_TEST_UNRECORDED_TTS})
endif()
# A streaming family that some card loads offline (the app catalog's per-card `streaming: false`; owner card 7e164bd7)
# also ships its offline graph, tts-<family>.offline.ops (tests/record_common.h, recording_key). The app's catalog test
# checks the same set from the cards' side.
set(SK_TEST_OFFLINE_RECORDED_TTS audio8_tts index_tts2 kokoro_tts m5_tts plapre soprano_tts supertonic vibevoice)
foreach(_f IN LISTS SK_TEST_OFFLINE_RECORDED_TTS)
    list(APPEND _sk_recorded_tts ${_f}.offline)
endforeach()
string(REPLACE ";" "," SK_TEST_RECORDED_TTS "${_sk_recorded_tts}")
string(REPLACE ";" "," SK_TEST_UNRECORDED_TTS_CSV "${SK_TEST_UNRECORDED_TTS}")
target_compile_definitions(test_common PRIVATE SK_TEST_RECORDED_TTS="${SK_TEST_RECORDED_TTS}")
# ggml.h for ggml_blck_size()/GGML_TYPE_* (fix round 1: the op-coverage block-size check).
target_link_libraries(test_common PRIVATE ggml)
# The module dir is where ggml's backend .so/.dll/.dylib files were written. Second arg is
# the requested n_threads: "3" (test_common) exercises "an explicit value is always honored
# verbatim"; "0" (test_common_threads_policy, same binary) exercises R32's
# min(hardware_concurrency, knee) policy — see test_common.cpp and sk_common.cpp's
# kThreadKnee, and vulkan-perf-investigation.md §Q2 for the spin-barrier oversubscription
# this guards against.
add_test(NAME test_common COMMAND test_common ${CMAKE_BINARY_DIR}/lib 3)
set_tests_properties(test_common PROPERTIES ENVIRONMENT "GGML_BACKEND_PATH=${CMAKE_BINARY_DIR}/lib")
add_test(NAME test_common_threads_policy COMMAND test_common ${CMAKE_BINARY_DIR}/lib 0)
set_tests_properties(test_common_threads_policy PROPERTIES ENVIRONMENT "GGML_BACKEND_PATH=${CMAKE_BINARY_DIR}/lib")

# Slice 2: ASR surface. Needs SK_TEST_ASR_GGUF (and, from Task 3, SK_TEST_ASR_STREAM_GGUF);
# exit code 77 = skipped, so a developer without the models still gets a green ctest.
add_executable(test_asr test_asr.cpp)
target_link_libraries(test_asr PRIVATE sokuji_native)
target_include_directories(test_asr PRIVATE ${transcribe_SOURCE_DIR}/examples/common)   # dr_wav.h
target_compile_definitions(test_asr PRIVATE SK_TEST_SAMPLE_WAV="${transcribe_SOURCE_DIR}/samples/jfk.wav")
add_test(NAME test_asr COMMAND test_asr ${CMAKE_BINARY_DIR}/lib)
set_tests_properties(test_asr PROPERTIES
    ENVIRONMENT "GGML_BACKEND_PATH=${CMAKE_BINARY_DIR}/lib"
    SKIP_RETURN_CODE 77)

# Speaker labels. Needs SK_TEST_DIAR_GGUF (Nemotron-3-Diarization Q8_0); exit code 77 = skipped.
add_executable(test_diar test_diar.cpp)
target_link_libraries(test_diar PRIVATE sokuji_native)
target_include_directories(test_diar PRIVATE ${transcribe_SOURCE_DIR}/examples/common)   # dr_wav.h
target_compile_definitions(test_diar PRIVATE SK_TEST_SAMPLE_WAV="${transcribe_SOURCE_DIR}/samples/jfk.wav")
add_test(NAME test_diar COMMAND test_diar ${CMAKE_BINARY_DIR}/lib)
set_tests_properties(test_diar PROPERTIES
    ENVIRONMENT "GGML_BACKEND_PATH=${CMAKE_BINARY_DIR}/lib"
    SKIP_RETURN_CODE 77)

# Slice 3: translation surface. Needs SK_TEST_TRANSLATE_GGUF (Qwen3-0.6B Q8_0);
# exit code 77 = skipped, so a developer without the model still gets a green ctest.
add_executable(test_translate test_translate.cpp)
target_link_libraries(test_translate PRIVATE sokuji_native)
add_test(NAME test_translate COMMAND test_translate ${CMAKE_BINARY_DIR}/lib)
set_tests_properties(test_translate PROPERTIES
    ENVIRONMENT "GGML_BACKEND_PATH=${CMAKE_BINARY_DIR}/lib"
    SKIP_RETURN_CODE 77)

# Slice 4: TTS surface. Needs SK_TEST_TTS_SUPERTONIC_DIR and SK_TEST_TTS_MOSS_DIR (each a
# directory holding one .gguf; audio.cpp materializes the family's config/voice-style
# sidecars from the GGUF's own embedded metadata); exit code 77 = skipped, so a developer
# without the models still gets a green ctest.
add_executable(test_tts test_tts.cpp)
target_link_libraries(test_tts PRIVATE sokuji_native)
add_test(NAME test_tts COMMAND test_tts ${CMAKE_BINARY_DIR}/lib)
set_tests_properties(test_tts PROPERTIES
    ENVIRONMENT "GGML_BACKEND_PATH=${CMAKE_BINARY_DIR}/lib"
    SKIP_RETURN_CODE 77)

# Spec A §3.2: the pure .ops text format (no backend, no model) — runs on every lane.
# sk_ops_format.cpp is compiled straight in: it has C++ linkage, so the shared library
# (which exports only the sk_* C ABI) cannot hand it to a test binary.
add_executable(test_ops_format test_ops_format.cpp ../src/sk_ops_format.cpp)
target_include_directories(test_ops_format PRIVATE ../src ../include)
target_link_libraries(test_ops_format PRIVATE ggml)
add_test(NAME test_ops_format COMMAND test_ops_format)

# Every per-family difference in what sk_tts_synth sends audio.cpp (src/sk_tts_request.h): options a
# family accepts, where its language goes, templates, presets, session task. No model, every lane.
add_executable(test_tts_request test_tts_request.cpp ../src/sk_tts_request.cpp)
target_include_directories(test_tts_request PRIVATE ../src)
add_test(NAME test_tts_request COMMAND test_tts_request)

# sk_tts_synth's offline and streaming paths (src/sk_tts_synth.h) on sessions of the test's own: what a request that makes
# no audio, a cancel or a throw comes to. No model, every lane; engine_runtime for audio.cpp's build_preparation_request.
# Not in the SOKUJI_RECORD_OPS configure: there audio.cpp's engine_runtime calls the op recorder's hooks
# (sk_recording_graph_plan_create / sk_recording_graph_compute, src/sk_ops_record.cpp), which live in the library this
# test does not link, so the link fails; that tree exists only for the op-recording gate.
if(NOT SOKUJI_RECORD_OPS)
    add_executable(test_tts_synth test_tts_synth.cpp ../src/sk_tts_synth.cpp)
    target_include_directories(test_tts_synth PRIVATE ../src ../include ${audiocpp_SOURCE_DIR}/include)
    target_link_libraries(test_tts_synth PRIVATE engine_runtime)
    add_test(NAME test_tts_synth COMMAND test_tts_synth)
endif()

# The per-thread "C" LC_CTYPE guard every audio.cpp entry point runs under (src/sk_locale.h): no
# byte >= 0x80 is a space inside it, whatever locale the process set, and it restores the thread's own.
add_executable(test_locale test_locale.cpp ../src/sk_locale.cpp)
target_include_directories(test_locale PRIVATE ../src)
add_test(NAME test_locale COMMAND test_locale)

# The audio.cpp compat shims (src/audiocpp_compat.h (D)/(E)) against the fork's documented
# equivalents, on the ggml we build. Header-only, so compiled straight in, with ggml-impl.h
# from the ggml source tree like the engine targets that force-include it.
add_executable(test_audiocpp_compat test_audiocpp_compat.cpp)
target_include_directories(test_audiocpp_compat PRIVATE ../src ${SOKUJI_GGML_SOURCE_DIR}/src)
target_link_libraries(test_audiocpp_compat PRIVATE ggml)
add_test(NAME test_audiocpp_compat COMMAND test_audiocpp_compat ${CMAKE_BINARY_DIR}/lib)
set_tests_properties(test_audiocpp_compat PROPERTIES ENVIRONMENT "GGML_BACKEND_PATH=${CMAKE_BINARY_DIR}/lib")

# No global symbol may be defined by two of the engines linked into the library: the linker keeps one silently
# (audiocpp_compat.h (H)). nm's output is ELF's here, so Linux only; the sources are the same everywhere.
if(CMAKE_SYSTEM_NAME STREQUAL "Linux" AND CMAKE_NM)
    add_test(NAME test_symbol_clash COMMAND sh ${CMAKE_CURRENT_SOURCE_DIR}/check_symbol_clash.sh ${CMAKE_NM}
        $<TARGET_FILE:transcribe> $<TARGET_FILE:llama> $<TARGET_FILE:engine_runtime>)
endif()

# Spec A §3.2: the op-recording driver. Only the SOKUJI_RECORD_OPS configure builds it —
# that variant rewires ggml_backend_graph_compute inside audio.cpp and never ships.
# Not an add_test: it is run by hand, once per family, to regenerate src/ops/*.ops.
if(SOKUJI_RECORD_OPS)
    add_executable(record_ops record_ops.cpp ../src/sk_ops_format.cpp ../src/sk_tts_request.cpp)
    target_link_libraries(record_ops PRIVATE sokuji_native ggml)
    target_include_directories(record_ops PRIVATE ../src)
endif()

# Spec A §3.2: re-record every cached family and diff against the shipped src/ops/*.ops — the
# pin-bump gate. Only the SOKUJI_RECORD_OPS configure builds it (same reason as record_ops
# above); exit code 77 = no model at all present, so a developer without the cache still gets
# a green ctest.
if(SOKUJI_RECORD_OPS)
    add_executable(test_ops_coverage test_ops_coverage.cpp ../src/sk_ops_format.cpp ../src/sk_tts_request.cpp)
    target_link_libraries(test_ops_coverage PRIVATE sokuji_native ggml)
    target_include_directories(test_ops_coverage PRIVATE ../src)
    target_compile_definitions(test_ops_coverage PRIVATE SK_TEST_UNRECORDED_TTS="${SK_TEST_UNRECORDED_TTS_CSV}")
    add_test(NAME test_ops_coverage COMMAND test_ops_coverage ${CMAKE_BINARY_DIR}/lib)
    set_tests_properties(test_ops_coverage PROPERTIES ENVIRONMENT "GGML_BACKEND_PATH=${CMAKE_BINARY_DIR}/lib" SKIP_RETURN_CODE 77)
endif()

# Spec A: the pure Vulkan-selection helper (no loader, no GPU) — runs on every lane.
add_executable(test_vk_select test_vk_select.cpp ../src/sk_vk_enum.cpp)
target_include_directories(test_vk_select PRIVATE ../src ../include)
target_link_libraries(test_vk_select PRIVATE ggml)
target_compile_definitions(test_vk_select PRIVATE SK_VK_ENUM_NO_LOADER=1)   # selection only; no dlopen path compiled
add_test(NAME test_vk_select COMMAND test_vk_select)
