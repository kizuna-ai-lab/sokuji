# sokuji_native_node.node — the Node-API addon over libsokuji_native, shipped beside it.
# NAPI_VERSION 8: one build per platform loads in Node >= 18 and in Electron (Node-API 10).
# The Node-API and node-addon-api headers are vendored (third_party/), so the build needs
# neither node-gyp nor a Node.js header download. The file name is sokuji_native_node, not
# sokuji_native, so it never shares a base name with sokuji_native.dll on Windows.
add_library(sokuji_native_node MODULE
    src/addon.cpp
    src/errors.cpp
    src/common.cpp
    src/worker.cpp
    src/asr.cpp
    src/diar.cpp
    src/translate.cpp
    src/tts.cpp
    src/resample.cpp
    third_party/speexdsp/resample.c)
set_target_properties(sokuji_native_node PROPERTIES
    OUTPUT_NAME sokuji_native_node
    PREFIX ""
    SUFFIX ".node"
    CXX_VISIBILITY_PRESET hidden
    VISIBILITY_INLINES_HIDDEN ON)   # rpath: the project-wide CMAKE_INSTALL_RPATH
target_include_directories(sokuji_native_node SYSTEM PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/third_party/node-api-headers/include
    ${CMAKE_CURRENT_SOURCE_DIR}/third_party/node-addon-api)
target_compile_definitions(sokuji_native_node PRIVATE
    NAPI_VERSION=8
    NODE_ADDON_API_DISABLE_DEPRECATED
    NAPI_CPP_EXCEPTIONS)
# speexdsp's resampler (BSD-3, third_party/speexdsp): float build, standalone (no config.h),
# every public symbol prefixed with sokuji_ so it never meets another copy in the process.
# (src/resample.cpp includes the same header, so it gets the same definitions.)
set_source_files_properties(third_party/speexdsp/resample.c src/resample.cpp PROPERTIES
    COMPILE_DEFINITIONS "FLOATING_POINT;OUTSIDE_SPEEX;RANDOM_PREFIX=sokuji")

# One std::thread per loaded model (src/worker.cpp).
find_package(Threads REQUIRED)
# CMAKE_DL_LIBS: the addon calls dlopen/dladdr itself (empty on Windows, a no-op on glibc >= 2.34).
target_link_libraries(sokuji_native_node PRIVATE sokuji_native Threads::Threads ${CMAKE_DL_LIBS})

if(WIN32)
    # The Node-API lives in the host executable. Link an import library that names it
    # node.exe and delay-load it; node-gyp's hook then hands the loader whichever executable
    # actually loaded the addon (electron.exe, the renamed app), as node-gyp builds do.
    set(_node_def ${CMAKE_CURRENT_SOURCE_DIR}/third_party/node-api-headers/def/node_api.def)
    set(_node_lib ${CMAKE_CURRENT_BINARY_DIR}/node.lib)
    add_custom_command(
        OUTPUT ${_node_lib}
        COMMAND ${CMAKE_AR} /nologo /def:${_node_def} /out:${_node_lib} /name:node.exe /machine:x64
        DEPENDS ${_node_def}
        COMMENT "sokuji-native: node.exe import library from node_api.def")
    add_custom_target(sokuji_native_node_implib DEPENDS ${_node_lib})
    add_dependencies(sokuji_native_node sokuji_native_node_implib)
    target_sources(sokuji_native_node PRIVATE third_party/win_delay_load_hook.cc)
    target_compile_definitions(sokuji_native_node PRIVATE HOST_BINARY="node.exe")
    target_compile_options(sokuji_native_node PRIVATE /EHsc)
    target_link_libraries(sokuji_native_node PRIVATE ${_node_lib} delayimp)
    target_link_options(sokuji_native_node PRIVATE /DELAYLOAD:node.exe)
elseif(APPLE)
    # napi_* resolve against the host process at load time.
    target_link_options(sokuji_native_node PRIVATE LINKER:-undefined,dynamic_lookup)
else()
    # Same C++ runtime floor as libsokuji_native (native/ci/check_linux_deps.py). The static
    # runtime's symbols stay local, so the addon never binds to (or overrides) the copy the
    # host process already has loaded. napi_* stay undefined: the host process exports them.
    # The version script exports only the module entry points.
    target_link_options(sokuji_native_node PRIVATE
        -static-libstdc++ -static-libgcc
        -Wl,--exclude-libs,ALL
        -Wl,--version-script=${CMAKE_CURRENT_SOURCE_DIR}/src/sokuji_native_node.map)
    set_target_properties(sokuji_native_node PROPERTIES
                          LINK_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/src/sokuji_native_node.map)
endif()

# init() and contract() read contract.json from the module directory. The stage gets it from
# the top-level install rule; the build tree's lib/, which the addon tests use as their module
# directory, gets the same file here.
add_custom_command(
    OUTPUT ${CMAKE_LIBRARY_OUTPUT_DIRECTORY}/contract.json
    COMMAND ${CMAKE_COMMAND} -E copy ${CMAKE_BINARY_DIR}/contract.json ${CMAKE_LIBRARY_OUTPUT_DIRECTORY}/contract.json
    DEPENDS ${CMAKE_BINARY_DIR}/contract.json)
add_custom_target(sokuji_native_node_contract DEPENDS ${CMAKE_LIBRARY_OUTPUT_DIRECTORY}/contract.json)
add_dependencies(sokuji_native_node sokuji_native_node_contract)

# Its own component, so the stage's `cmake --install ... --component sokuji` is unchanged.
# A MODULE library is a LIBRARY artifact on every platform; RUNTIME is listed for symmetry.
install(TARGETS sokuji_native_node
        LIBRARY DESTINATION . COMPONENT sokuji_node
        RUNTIME DESTINATION . COMPONENT sokuji_node)

# The addon's own suites, when a Node.js is around (test/*.test.mjs; the model-backed ones skip
# themselves while their SK_TEST_* variable is unset). The files are listed one by one:
# `node --test <dir>` is not the same thing on every Node (24 refuses a directory), and no
# shell is involved here to expand a glob. --test-concurrency=1: each file loads models, and
# files in parallel oversubscribe the cores (the ASR suite ran 10-20x slower).
find_program(NODE_EXECUTABLE node)
if(NODE_EXECUTABLE)
    file(GLOB _node_tests CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/test/*.test.mjs)
    add_test(NAME test_node_addon
             COMMAND ${NODE_EXECUTABLE} --test --test-concurrency=1 ${_node_tests})
    set_tests_properties(test_node_addon PROPERTIES
        # SOKUJI_TTS_SEED: tts.test.mjs compares two syntheses, so the seed every synthesis would otherwise draw at random
        # is fixed here, in the environment node starts with (on Windows the library's CRT never sees a later
        # process.env change).
        ENVIRONMENT "SOKUJI_NATIVE_DIR=${CMAKE_LIBRARY_OUTPUT_DIRECTORY};SOKUJI_NATIVE_NODE=$<TARGET_FILE:sokuji_native_node>;SK_TEST_SAMPLE_WAV=${transcribe_SOURCE_DIR}/samples/jfk.wav;SOKUJI_TTS_SEED=0"
        TIMEOUT 3600)
else()
    message(STATUS "sokuji-native: no node executable found, the addon's test_node_addon test is not registered")
endif()
