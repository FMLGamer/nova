#!/usr/bin/env bash
# A small FFmpeg for Nova for Android (ffmpeg + ffprobe, statically linked, nothing but Android's own C library):
# enough for what Nova's server asks of it on a phone. It reads any common file (Matroska, MP4, MPEG-TS, AVI),
# decodes every common audio format (Dolby Digital and Digital Plus, TrueHD, DTS, FLAC, Opus...) and writes AAC,
# copies video as-is (the phone's browser engine decodes H.264/H.265/VP9/AV1 itself) and handles text subtitles.
# No video encoders: a phone can't convert video fast enough in software.
#
# Usage: build-ffmpeg-android.sh <abi> <out-dir>      (abi: arm64-v8a, armeabi-v7a, x86_64)
# Needs: the Android NDK (ANDROID_NDK_HOME or ANDROID_NDK_LATEST_HOME), curl, tar, make.
# Writes <out-dir>/libnovaffmpeg.so and libnovaffprobe.so (programs named like libraries, see bundle-android.mjs).
set -euo pipefail
VERSION=7.1.1
ABI="$1"
OUT="$(mkdir -p "$2" && cd "$2" && pwd)"
NDK="${ANDROID_NDK_HOME:-${ANDROID_NDK_LATEST_HOME:-}}"
[ -d "$NDK" ] || { echo "No Android NDK (set ANDROID_NDK_HOME)"; exit 1; }
API=24
EXTRA=()
case "$ABI" in
  arm64-v8a) ARCH=aarch64; CPU=armv8-a; CC_PREFIX=aarch64-linux-android; EXTRA=(--enable-neon) ;;
  armeabi-v7a) ARCH=arm; CPU=armv7-a; CC_PREFIX=armv7a-linux-androideabi; EXTRA=(--enable-neon --extra-cflags="-mfpu=neon -mfloat-abi=softfp") ;;
  x86_64) ARCH=x86_64; CPU=x86-64; CC_PREFIX=x86_64-linux-android; EXTRA=(--disable-x86asm) ;;
  *) echo "Unknown ABI $ABI"; exit 1 ;;
esac
TC="$NDK/toolchains/llvm/prebuilt/linux-x86_64"
WORK="${TMPDIR:-/tmp}/nova-ffmpeg-$ABI"
rm -rf "$WORK" && mkdir -p "$WORK" && cd "$WORK"
curl -fsSL "https://ffmpeg.org/releases/ffmpeg-$VERSION.tar.xz" | tar -xJ
cd "ffmpeg-$VERSION"

join() { local IFS=,; echo "$*"; }
DEMUXERS=(matroska mov mpegts avi flv ogg wav aac ac3 eac3 dts truehd flac mp3 srt ass webvtt hls)
MUXERS=(mp4 ipod matroska webm mpegts hls segment webvtt ass srt adts null)
DECODERS=(aac aac_latm ac3 eac3 dca truehd mlp flac opus vorbis mp3 mp3float mp2 mp2float alac
  pcm_s16le pcm_s16be pcm_s24le pcm_s24be pcm_s32le pcm_f32le pcm_bluray pcm_dvd
  ass ssa subrip srt webvtt mov_text text)
ENCODERS=(aac ass ssa subrip srt webvtt mov_text)
PARSERS=(h264 hevc av1 vp8 vp9 mpeg4video mpegvideo aac aac_latm ac3 dca mlp flac opus vorbis mpegaudio)
BSFS=(h264_mp4toannexb hevc_mp4toannexb aac_adtstoasc extract_extradata vp9_superframe av1_frame_merge dump_extradata null)
FILTERS=(aresample aformat anull null volume pan asetnsamples)
PROTOCOLS=(file pipe http tcp)

./configure \
  --target-os=android --arch="$ARCH" --cpu="$CPU" --enable-cross-compile \
  --cc="$TC/bin/${CC_PREFIX}${API}-clang" --cxx="$TC/bin/${CC_PREFIX}${API}-clang++" \
  --ar="$TC/bin/llvm-ar" --nm="$TC/bin/llvm-nm" --ranlib="$TC/bin/llvm-ranlib" --strip="$TC/bin/llvm-strip" \
  --sysroot="$TC/sysroot" \
  --enable-static --disable-shared --enable-pic --disable-debug --disable-doc --disable-autodetect --enable-zlib \
  --disable-everything --enable-ffmpeg --enable-ffprobe --disable-ffplay \
  --enable-swresample --disable-swscale --disable-avdevice --disable-postproc \
  --enable-demuxer="$(join "${DEMUXERS[@]}")" \
  --enable-muxer="$(join "${MUXERS[@]}")" \
  --enable-decoder="$(join "${DECODERS[@]}")" \
  --enable-encoder="$(join "${ENCODERS[@]}")" \
  --enable-parser="$(join "${PARSERS[@]}")" \
  --enable-bsf="$(join "${BSFS[@]}")" \
  --enable-filter="$(join "${FILTERS[@]}")" \
  --enable-protocol="$(join "${PROTOCOLS[@]}")" \
  --extra-ldflags="-Wl,-z,max-page-size=16384" \
  "${EXTRA[@]}"
make -j"$(nproc)" ffmpeg ffprobe
"$TC/bin/llvm-strip" ffmpeg ffprobe
cp ffmpeg "$OUT/libnovaffmpeg.so"
cp ffprobe "$OUT/libnovaffprobe.so"
chmod 755 "$OUT/libnovaffmpeg.so" "$OUT/libnovaffprobe.so"
ls -l "$OUT"/libnovaff*.so
