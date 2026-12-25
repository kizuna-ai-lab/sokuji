include(FetchContent)
set(FETCHCONTENT_QUIET OFF)

# Pins are commit SHAs, not tag names: a tag can be moved, a commit cannot.
#
# GIT_SHALLOW with a SHA: CMake clones `--depth 1 --no-single-branch` (every branch tip
# and every tag, one commit deep) and then checks the SHA out. That works only while each
# pin is a commit some tag or branch tip points at — three of the four below (ggml,
# llama.cpp, audio.cpp) are release-tag commits fetched shallow this way, which is what
# their pin comments record. transcribe.cpp is the exception: it is fetched without
# GIT_SHALLOW because its release tags have moved after the fact (see its own comment
# below), and a full clone finds a pinned commit whether or not a tag still names it. A mid-history SHA
# fails at configure with "Failed to checkout tag: '<sha>'"; if a pin ever has to be one,
# drop GIT_SHALLOW for that upstream. Kept because a full llama.cpp history is several
# hundred MB per lane.
set(_ggml_patch "")
if(SOKUJI_GGML_PATCH_SPEC)
    # SOKUJI_GGML_PATCH_SPEC is a LIST. Interpolating it inside the path would prefix
    # only its first element, so the arguments are built one spec at a time.
    set(_ggml_patch_specs "")
    foreach(_spec IN LISTS SOKUJI_GGML_PATCH_SPEC)
        list(APPEND _ggml_patch_specs ${CMAKE_CURRENT_LIST_DIR}/../patches/${_spec})
    endforeach()
    set(_ggml_patch
        PATCH_COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_LIST_DIR}/patch_upstream.py
                      <SOURCE_DIR> ${_ggml_patch_specs})
endif()
FetchContent_Declare(ggml
    GIT_REPOSITORY https://github.com/ggml-org/ggml.git
    GIT_TAG        1b7fc2e968acd728a254926a97e673ce375e0942   # v1.3.0
    GIT_SHALLOW    TRUE
    GIT_PROGRESS   TRUE
    ${_ggml_patch})
set(SOKUJI_GGML_VERSION "1.3.0")

FetchContent_MakeAvailable(ggml)
set(SOKUJI_GGML_SOURCE_DIR "${ggml_SOURCE_DIR}")
# ggml gives its two shared libraries VERSION/SOVERSION, i.e. libggml.so.1.1.1 plus the
# libggml.so.0 and libggml.so symlinks (same on macOS). A wheel is a zip: it cannot carry
# symlinks, so each link became a full third copy of the library. Nothing outside this
# wheel ever links these — the engines are static inside libsokuji_native and the backend
# modules are dlopened — so the plain unversioned name is all that is needed. The
# properties are unset, not blanked: an empty SOVERSION still yields "libggml.so." .
set_property(TARGET ggml ggml-base PROPERTY VERSION)
set_property(TARGET ggml ggml-base PROPERTY SOVERSION)

# Four patches (native/patches/transcribe.cpp.json): reuse our ggml if already
# present instead of transcribe.cpp building its own copy; fix transcribe's own
# include path, which breaks when it is nested instead of top-level; and leave out
# the two uses of ggml fields only transcribe's own ggml patches add (its
# backend-registration filter, and the device UUID in its device info).
FetchContent_Declare(transcribe
    GIT_REPOSITORY https://github.com/handy-computer/transcribe.cpp.git
    # The pin is the commit the v0.6.0 tag points at. Fetched without GIT_SHALLOW, as the
    # 0.2.4 and 0.5.1 pins before it were: upstream has re-pointed release tags after the fact
    # (v0.2.4 moved twice on 2026-09-25, CI/packaging-only), and a full clone checks a pinned
    # commit out whether or not a tag still points at it.
    GIT_TAG        fcdf11ce393741db1bf7a84c9d3b6d74c6684866   # v0.6.0
    GIT_PROGRESS   TRUE
    PATCH_COMMAND  ${Python3_EXECUTABLE} ${CMAKE_CURRENT_LIST_DIR}/patch_upstream.py
                   <SOURCE_DIR> ${CMAKE_CURRENT_LIST_DIR}/../patches/transcribe.cpp.json)
set(SOKUJI_TRANSCRIBE_VERSION "0.6.0")

# transcribe.cpp options: static, dynamic ggml backends, nothing but the library.
#
# TRANSCRIBE_GGML_BACKEND_DL stays OFF: it only matters when transcribe.cpp
# builds its own embedded ggml as a shared lib (the add_subdirectory we bypass
# above), and it hard-fails configure when TRANSCRIBE_BUILD_SHARED is OFF.
set(TRANSCRIBE_BUILD_SHARED OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_GGML_BACKEND_DL OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_USE_SYSTEM_BLAS OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_VULKAN OFF CACHE BOOL "" FORCE)   # backends come from the shared ggml, not from transcribe's own flags
set(TRANSCRIBE_METAL  OFF CACHE BOOL "" FORCE)
set(TRANSCRIBE_CUDA   OFF CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(transcribe)

# llama.cpp already guards with `if (NOT TARGET ggml AND NOT LLAMA_USE_SYSTEM_GGML)`,
# so it reuses our ggml target above instead of building its own copy: no patch needed.
FetchContent_Declare(llama
    GIT_REPOSITORY https://github.com/ggml-org/llama.cpp.git
    GIT_TAG        7b923e60af99239b876f33c192b736623ab573cf   # v1.2.0 (in-tree ggml 1.3.0)
    GIT_SHALLOW    TRUE
    GIT_PROGRESS   TRUE)
set(SOKUJI_LLAMA_VERSION "1.2.0")   # upstream tag is v1.2.0; the string is normalised like the other three

set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(LLAMA_CURL OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_COMMON OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF)   # engines are static; ggml above was added while this was ON
FetchContent_MakeAvailable(llama)

# audio.cpp's CMake adds AUDIOCPP_GGML_SOURCE_DIR as a subdirectory unconditionally
# (CMakeLists.txt, also at v0.9.9); the JSON patch guards that one line with
# `if(NOT TARGET ggml)` so it reuses our ggml target instead of building its own copy.
# The directory-exists check just above that line stays satisfied because we point
# AUDIOCPP_GGML_SOURCE_DIR at our already-fetched upstream tree below.
FetchContent_Declare(audiocpp
    GIT_REPOSITORY https://github.com/0xShug0/audio.cpp.git
    GIT_TAG        488cdc6f4b2e16ce01f000c5d93e717e70c0ff76   # v0.9.9
    GIT_SHALLOW    TRUE
    GIT_PROGRESS   TRUE
    # No submodules. FetchContent clones every submodule recursively by default, and 0.8.x
    # added one: external/audio.cpp-server-frontends, optional adapters for audiocpp_server
    # (AUDIOCPP_BUILD_SERVER_FRONTENDS, default OFF), registered with an SSH URL. We never
    # build it, and a runner without an SSH key fails the whole configure trying to clone it.
    # An empty list means "none" under CMP0097, which cmake_minimum_required(3.28) sets NEW.
    GIT_SUBMODULES ""
    # audio.cpp declares its CLI/server/converter executables unconditionally; we only
    # ever build the targets sokuji_native links, so the rest is never compiled.
    EXCLUDE_FROM_ALL
    PATCH_COMMAND  ${Python3_EXECUTABLE} ${CMAKE_CURRENT_LIST_DIR}/patch_upstream.py
                   <SOURCE_DIR> ${CMAKE_CURRENT_LIST_DIR}/../patches/audio.cpp.json)
set(SOKUJI_AUDIOCPP_VERSION "0.9.9")   # upstream tag is v0.9.9; normalised like llama's

set(AUDIOCPP_GGML_SOURCE_DIR "${SOKUJI_GGML_SOURCE_DIR}" CACHE PATH "" FORCE)
set(AUDIOCPP_MODEL_SET "custom" CACHE STRING "" FORCE)
# "silero_vad" is NOT in this list: audio.cpp keeps silero_vad (and marblenet_vad)
# outside the selectable model composite - they are always compiled in and always
# registered by engine::runtime::make_default_registry() regardless of AUDIOCPP_MODELS
# (see CMakeLists.txt around its "kept outside the selectable composite list for now"
# comment, and src/framework/runtime/registry.cpp). Listing "silero_vad" here would hit
# `message(FATAL_ERROR "Unknown AUDIOCPP_MODELS entry: silero_vad")` since it was never
# registered via audiocpp_add_model(). sk_audio_families() (sk_selftest.cpp) reports the
# registry verbatim instead — a raw "what got compiled" diagnostic that includes those
# companions, NOT a support list; which families are supported is the sidecar's Python
# catalog's job. See that function's own comment for the full story, including
# "moss_tts_nano" sharing its CMake target/loader list with "moss_tts_local". The nine
# names selected below currently surface as twelve registry families for that reason.
#
# "voxcpm1" is a COMMUNITY model (src/community_models/voxcpm1). audio.cpp registers it
# through the same audiocpp_add_model() call as the rest, so the custom set resolves it
# through the same AUDIOCPP_MODEL_ALIAS_* table and no separate knob is needed.
#
# Batch 3 adds nine names. Its tenth family, gradium_phonon, is not listed: audio.cpp compiles it into the pocket_tts
# target and registers its loader with pocket_tts's (CMakeLists.txt, engine_model_pocket_tts's LOADERS), so it is
# already in.
#
# Batch 4 adds five names (vieneu_v3_turbo is deferred, kizuna-ai-lab/sokuji#911). outetts's DEPENDS (audio.cpp
# CMakeLists.txt, its audiocpp_add_model block) compiles qwen3_asr and qwen3_forced_aligner with it: its GGUF carries the
# forced aligner that splits a clip's transcript. They stay off this list: compiled as a dependency, neither registers a
# loader, so sk_audio_families() does not report them.
#
# audio.cpp 0.9.9 adds seven names (irodori_tts_v5 onwards). Gradium Phonon 40M and Kitten TTS 2 Mini need none: the
# gradium_phonon and kitten_tts2 loaders already here read them.
set(AUDIOCPP_MODELS
    "moss_tts_nano;qwen3_tts;omnivoice;pocket_tts;supertonic;voxcpm1;voxcpm2;irodori_tts;index_tts2;ming3_tts;m5_tts;cosyvoice3;fireredtts3;zonos3;audio8_tts;lfm3_audio;chatterbox;magpie_tts;kokoro_tts;miotts;dots_tts;vibevoice;voxmel_tts;plapre;lfm2_audio;glm_tts;kitten_tts2;neutts;kitten_tts;inflect_v2;piper_tts;sanotts;soprano_tts;sopro_tts;tiny_voca;pocket_tts_small;chatterbox_turbo;outetts;voxtral_tts;zipvoice;breeze_tts;fish_audio;irodori_tts_v5;libra_tts;chotu_tts;longcat_audiodit2;kale_tts;gigaedge_tts;reverb"
    CACHE STRING "" FORCE)
set(AUDIOCPP_DEPLOYMENT_BUILD ON CACHE BOOL "" FORCE)        # model specs compiled in: no runtime JSON dir to ship
# eSpeak-ng 1.52.0 (GPL-3.0-or-later) linked in, not dlopen'ed from the system: kokoro_tts cannot phonemize without it,
# and a user's machine rarely has it (owner, cards 4248eebf and 1dc14cbc). audio.cpp builds it as an ExternalProject
# (cmake/espeak_static.cmake) and compiles its data natively into _deps/espeak-static/build/espeak-ng-data, which
# native/CMakeLists.txt puts beside libsokuji_native; sk_tts_load points AUDIOCPP_ESPEAK_DATA at it.
set(AUDIOCPP_STATIC_ESPEAK ON CACHE BOOL "" FORCE)
# eSpeak-ng copies its data folder's path into char path_home[N_PATH_HOME] (speech.h:59-83, speech.c:247-259): 160 bytes
# on POSIX, 230 on Windows. A longer path is cut short and eSpeak-ng quietly looks elsewhere (speech.c:306-338), and a
# packaged app's folder can be longer than 160 bytes (macOS App Translocation). This one number is the size both ways:
# audio.cpp's eSpeak-ng build gets it (patches/audio.cpp.json: espeak_static.cmake passes it on, espeak_patch.cmake makes
# it the espeak-ng library's N_PATH_HOME), and native/CMakeLists.txt hands it to this library as SK_ESPEAK_PATH_HOME, so
# sk_tts_request.cpp never gives eSpeak-ng a path that would not fit (sk_tts_request.h, espeak_path_fits).
set(SOKUJI_ESPEAK_PATH_HOME 1024)
set(AUDIOCPP_BUILD_NATIVE_MODEL_MANAGER OFF CACHE BOOL "" FORCE)
# 0.8.x adds a C ABI shared library (include/audiocpp.h). It defaults OFF; forced OFF so a
# changed upstream default can never put a second engine library into the wheel
# (single-shared-ggml rule, ci/check_single_ggml.py).
set(AUDIOCPP_BUILD_C_API OFF CACHE BOOL "" FORCE)
set(ENGINE_ENABLE_CPU_ALL_VARIANTS OFF CACHE BOOL "" FORCE)  # we own the ggml knobs (ggml_options.cmake)
set(ENGINE_ENABLE_NATIVE_CPU OFF CACHE BOOL "" FORCE)
set(ENGINE_ENABLE_CUDA OFF CACHE BOOL "" FORCE)
set(ENGINE_ENABLE_HIP OFF CACHE BOOL "" FORCE)
set(ENGINE_ENABLE_VULKAN ${GGML_VULKAN} CACHE BOOL "" FORCE)
set(ENGINE_ENABLE_METAL ${GGML_METAL} CACHE BOOL "" FORCE)
set(ENGINE_ENABLE_OPENMP OFF CACHE BOOL "" FORCE)            # matches GGML_OPENMP=OFF: no libgomp anywhere
# audio.cpp force-sets GGML_LLAMAFILE from this; give it the value ggml_options.cmake
# already decided so that force is a no-op and a re-configure changes nothing.
set(ENGINE_ENABLE_LLAMAFILE ${GGML_LLAMAFILE} CACHE BOOL "" FORCE)
set(ENGINE_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(ENGINE_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(ENGINE_BUILD_WARMBENCH OFF CACHE BOOL "" FORCE)
# EXCLUDE_FROM_ALL rides on the FetchContent_Declare above (CMake 3.28+), so this is a
# plain MakeAvailable rather than the deprecated Populate + add_subdirectory pair.
# audio.cpp force-sets several GGML_* cache entries from here on; every one of them is
# decided in ggml_options.cmake, which runs before ggml is configured on every
# configure — so there is nothing to re-assert afterwards.
FetchContent_MakeAvailable(audiocpp)
