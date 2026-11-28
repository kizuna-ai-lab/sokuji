#!/usr/bin/env bash
# The models test_ops_coverage re-records from (native/README.md's cache layout).
C=${SOKUJI_NATIVE_TEST_CACHE:-$HOME/.cache/sokuji-native-tests}
export SK_TEST_ASR_GGUF=$C/whisper-tiny-Q8_0.gguf
export SK_TEST_ASR_STREAM_GGUF=$C/moonshine-streaming-tiny-Q8_0.gguf
export SK_TEST_TRANSLATE_GGUF=$C/Qwen3-0.6B-Q8_0.gguf
export SK_TEST_TTS_MOSS_DIR=$C/tts/moss-tts-nano
export SK_TEST_TTS_SUPERTONIC_DIR=$C/tts/supertonic-3
export SK_TEST_TTS_QWEN3_DIR=$C/tts/qwen3-tts-0.6b
export SK_TEST_TTS_OMNIVOICE_DIR=$C/tts/omnivoice-0.6b
export SK_TEST_TTS_POCKET_DIR=$C/tts/pocket-tts-en
export SK_TEST_TTS_VOXCPM1_DIR=$C/tts/voxcpm1-0.5b
export SK_TEST_TTS_VOXCPM2_DIR=$C/tts/voxcpm2
export SK_TEST_TTS_IRODORI_DIR=$C/tts/irodori-tts-v4-small
export SK_TEST_TTS_INDEX_DIR=$C/tts/index-tts2.5
export SK_TEST_TTS_MING3_DIR=$C/tts/ming3-tts-0.5b
export SK_TEST_TTS_M5_CLONE_DIR=$C/tts/m5-tts-voiceclone
export SK_TEST_TTS_M5_CUSTOM_DIR=$C/tts/m5-tts-customvoice
export SK_TEST_TTS_COSYVOICE3_DIR=$C/tts/cosyvoice3
export SK_TEST_TTS_FIRERED_BASE_DIR=$C/tts/fireredtts3-base
export SK_TEST_TTS_FIRERED_INSTRUCT_DIR=$C/tts/fireredtts3-instruct
export SK_TEST_TTS_ZONOS3_GGUF=$C/tts/zonos3-mini/backbone-ptq.gguf      # its two companions sit next to it
export SK_TEST_TTS_AUDIO8_REALISTIC_DIR=$C/tts/audio8-tts-realistic
export SK_TEST_TTS_AUDIO8_PREVIEW_DIR=$C/tts/audio8-tts-0.6b
export SK_TEST_TTS_LFM3_GGUF=$C/tts/lfm3-audio-2b/LFM3-Audio-2B-Q8_0.gguf      # its mmproj sits next to it
exec "$@"
