#!/usr/bin/env bash
# Builds Sokuji's WebAssembly Mecari (src/lib/reading/ja/vendor/mecari/sokuji_mecari.{js,wasm})
# from google/mecari at a pinned commit, plus this directory's patch and entry point.
#
#   scripts/mecari-wasm/build.sh [--install] [work dir]
#
# The work dir (default ~/.cache/sokuji-mecari-wasm) holds the tools, the source
# and Bazel's cache, about 6 GB; a second run reuses them. The two files land in
# <work dir>/out/; with --install also in the vendor directory, and the licences
# of everything the wasm is built from in scripts/mecari-wasm/licenses/. Prints their
# SHA-256: the .github/workflows/mecari-wasm.yml check compares them with the
# committed files.
#
# Linux x86_64 or arm64, with git, curl, tar and xz. Every download is pinned.
# Mecari's host tools (the ICU data builder) need Clang >= 22 and libc++, which
# Linux distributions do not ship yet, so the build brings LLVM's own release.
set -euo pipefail

MECARI_REPO=https://github.com/google/mecari.git
MECARI_COMMIT=5faf9a60aa70ca7433ed476d7a0a80c22f476b5a
BAZEL_VERSION=9.3.3
BAZELISK_VERSION=1.31.0
LLVM_VERSION=23.1.7

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    BAZELISK_ARCH=amd64 BAZELISK_SHA256=37c6c243a5a0d2cb6a16a74012c108c47ae9eb5c0455251881e66e7f393a4ce1
    LLVM_ARCH=X64 LLVM_SHA256=18d3b71c62d87d2593e10fb8043b2c7484f3467fd2628c0055ff4629bfe48d78
    TRIPLE=x86_64-unknown-linux-gnu ;;
  Linux-aarch64 | Linux-arm64)
    BAZELISK_ARCH=arm64 BAZELISK_SHA256=202bd85dfd6b427187ffa0cf4892dbae7796ddd37a66f69c75519260492c4aaf
    LLVM_ARCH=ARM64 LLVM_SHA256=66cef051e42dd9b131130495079886549a51c6c03766636a7ec3d505c04ff153
    TRIPLE=aarch64-unknown-linux-gnu ;;
  *) echo "build.sh: Linux x86_64 or arm64 only, not $(uname -s) $(uname -m)" >&2; exit 2 ;;
esac

INSTALL=0
if [ "${1:-}" = "--install" ]; then INSTALL=1; shift; fi
HERE=$(cd "$(dirname "$0")" && pwd)
VENDOR=$(cd "$HERE/../../src/lib/reading/ja/vendor/mecari" && pwd)
WORK=${1:-$HOME/.cache/sokuji-mecari-wasm}
mkdir -p "$WORK/tools" "$WORK/out"
WORK=$(cd "$WORK" && pwd)

# Downloads $1 to $2 unless $2 is already there with SHA-256 $3; fails on any other hash.
fetch() {
  local url=$1 file=$2 sha=$3
  if [ -f "$file" ] && echo "$sha  $file" | sha256sum -c --status; then return; fi
  rm -f "$file"
  curl -fsSL --retry 3 -o "$file.part" "$url"
  echo "$sha  $file.part" | sha256sum -c --status || { echo "build.sh: $url is not the pinned file" >&2; rm -f "$file.part"; exit 1; }
  mv "$file.part" "$file"
}

BAZELISK=$WORK/tools/bazelisk-$BAZELISK_VERSION
fetch "https://github.com/bazelbuild/bazelisk/releases/download/v$BAZELISK_VERSION/bazelisk-linux-$BAZELISK_ARCH" "$BAZELISK" "$BAZELISK_SHA256"
chmod +x "$BAZELISK"

# Only the compiler, the linker and libc++ of the 2 GB release, about 0.7 GB unpacked.
LLVM=$WORK/tools/LLVM-$LLVM_VERSION-Linux-$LLVM_ARCH
if [ ! -x "$LLVM/bin/clang" ]; then
  TARBALL=$WORK/tools/LLVM-$LLVM_VERSION-Linux-$LLVM_ARCH.tar.xz
  fetch "https://github.com/llvm/llvm-project/releases/download/llvmorg-$LLVM_VERSION/LLVM-$LLVM_VERSION-Linux-$LLVM_ARCH.tar.xz" "$TARBALL" "$LLVM_SHA256"
  top=LLVM-$LLVM_VERSION-Linux-$LLVM_ARCH
  rm -rf "$LLVM"
  tar -xJf "$TARBALL" -C "$WORK/tools" --wildcards \
    "$top/bin/clang" "$top/bin/clang++" "$top/bin/clang-${LLVM_VERSION%%.*}" "$top/bin/clang-cpp" \
    "$top/bin/lld" "$top/bin/ld.lld" "$top/bin/llvm-ar" "$top/bin/llvm-ranlib" "$top/bin/llvm-nm" \
    "$top/bin/llvm-objcopy" "$top/bin/llvm-strip" \
    "$top/include/c++/*" "$top/include/$TRIPLE/*" "$top/lib/clang/*" "$top/lib/$TRIPLE/*"
  rm -f "$TARBALL"
fi

# Mecari at the pinned commit, with Sokuji's patch to its web core and Sokuji's entry point.
SRC=$WORK/mecari
if [ ! -d "$SRC/.git" ]; then
  git init -q "$SRC"
  git -C "$SRC" remote add origin "$MECARI_REPO"
fi
git -C "$SRC" fetch -q --depth 1 origin "$MECARI_COMMIT"
git -C "$SRC" checkout -q --force "$MECARI_COMMIT"
git -C "$SRC" clean -q -fdx -e /bazel-\*
git -C "$SRC" apply "$HERE/mecari-web-core.patch"
mkdir -p "$SRC/sokuji"
cp "$HERE/BUILD.bazel" "$SRC/sokuji/BUILD"
cp "$HERE/sokuji_mecari_wasm.cc" "$SRC/sokuji/"
echo "$BAZEL_VERSION" > "$SRC/.bazelversion"

# Host tools are built with that LLVM and libc++ (found at run time through the rpath).
cat > "$WORK/host.bazelrc" <<EOF
common --repo_env=CC=$LLVM/bin/clang
common --repo_env=CXX=$LLVM/bin/clang++
common --repo_env=BAZEL_CXXOPTS=-stdlib=libc++
common --repo_env=BAZEL_LINKOPTS=-stdlib=libc++:-lm:-fuse-ld=lld:-Wl,--disable-new-dtags,-rpath,$LLVM/lib/$TRIPLE
common --repo_env=PATH=$LLVM/bin:/usr/local/bin:/usr/bin:/bin
EOF

cd "$SRC"
USE_BAZEL_VERSION=$BAZEL_VERSION "$BAZELISK" --output_user_root="$WORK/bazel-root" --bazelrc="$WORK/host.bazelrc" \
  build --config=opt //sokuji:sokuji_mecari_wasm
BIN=$(USE_BAZEL_VERSION=$BAZEL_VERSION "$BAZELISK" --output_user_root="$WORK/bazel-root" --bazelrc="$WORK/host.bazelrc" \
  cquery --config=opt --output=files //sokuji:sokuji_mecari_wasm 2>/dev/null | grep -m1 '\.wasm$')
DIR=$(dirname "$SRC/$BIN")
install -m 0644 "$DIR/sokuji_mecari.wasm" "$DIR/sokuji_mecari.js" "$WORK/out/"
if [ "$INSTALL" = 1 ]; then
  install -m 0644 "$WORK/out/sokuji_mecari.wasm" "$WORK/out/sokuji_mecari.js" "$VENDOR/"
  # The licences of what the wasm is built from, as the build's sources carry them (THIRD_PARTY_NOTICES.md lists them).
  EXT=$(USE_BAZEL_VERSION=$BAZEL_VERSION "$BAZELISK" --output_user_root="$WORK/bazel-root" --bazelrc="$WORK/host.bazelrc" info output_base 2>/dev/null)/external
  EMSCRIPTEN=$(ls -d "$EXT"/emsdk++emscripten_deps+emscripten_bin_linux*/emscripten | head -n 1)
  LICENSES=$HERE/licenses
  install -m 0644 "$SRC/LICENSE" "$LICENSES/mecari.txt"
  for pair in abseil-cpp:LICENSE boringssl:LICENSE flatbuffers:LICENSE gloop:LICENSE googletest:LICENSE icu:LICENSE \
      libunibreak:LICENCE marisa-trie:COPYING.md protobuf:LICENSE re2:LICENSE subako_nlp:LICENSE tcmalloc:LICENSE \
      xxhash:LICENSE xz:COPYING zlib:LICENSE; do
    install -m 0644 "$EXT/${pair%%:*}+/${pair#*:}" "$LICENSES/${pair%%:*}.txt"
  done
  install -m 0644 "$EMSCRIPTEN/LICENSE" "$LICENSES/emscripten.txt"
  install -m 0644 "$EMSCRIPTEN/system/lib/libc/musl/COPYRIGHT" "$LICENSES/musl.txt"
  install -m 0644 "$EMSCRIPTEN/system/lib/libcxx/LICENSE.TXT" "$LICENSES/libcxx.txt"
fi
(cd "$WORK/out" && sha256sum sokuji_mecari.wasm sokuji_mecari.js)
