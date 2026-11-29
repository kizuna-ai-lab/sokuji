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
export SK_TEST_TTS_CHATTERBOX_DIR=$C/tts/chatterbox
export SK_TEST_TTS_MAGPIE_DIR=$C/tts/magpie-tts-357m
export SK_TEST_TTS_KOKORO_DIR=$C/tts/kokoro-82m
export SK_TEST_TTS_MIOTTS_GGUF=$C/tts/miotts-1.7b/miotts-1.7b-q8_0.gguf      # its MioCodec sits next to it
export SK_TEST_TTS_DOTS_SOAR_DIR=$C/tts/dots-tts-soar
export SK_TEST_TTS_DOTS_MF_DIR=$C/tts/dots-tts-mf
export SK_TEST_TTS_VIBEVOICE_DIR=$C/tts/vibevoice-1.5b
export SK_TEST_TTS_VIBEVOICE7B_DIR=$C/tts/vibevoice-7b
export SK_TEST_TTS_VOXMEL_DIR=$C/tts/voxmel-tts-0.6b
export SK_TEST_TTS_PLAPRE_DIR=$C/tts/plapre-3
export SK_TEST_TTS_LFM2_GGUF=$C/tts/lfm2.5-audio-1.5b/LFM2.5-Audio-1.5B-Q8_0.gguf      # mmproj, vocoder, tokenizer beside it
export SK_TEST_TTS_LFM2_JP_GGUF=$C/tts/lfm2.5-audio-1.5b-jp/LFM2.5-Audio-1.5B-JP-Q8_0.gguf
exec "$@"
