#!/usr/bin/env bash
# Nova for Android in an emulator (CI): start the phone's own server and use it through adb's port forward.
# Usage: android-smoke.sh path/to/app-debug.apk
set -uo pipefail
APK="$1"
PKG=io.github.fmlgamer.nova
URL=http://127.0.0.1:11471

adb install -r "$APK"
adb shell am start -n "$PKG/.MainActivity" --ez novaLocalServer true
adb forward tcp:11471 tcp:11471

ok=""
for _ in $(seq 1 150); do
  if curl -sf "$URL/healthz"; then ok=1; break; fi
  sleep 2
done
echo
echo "---- app log"
adb logcat -d -s NovaLocal:V | tail -n 40
echo "---- server log"
adb shell run-as "$PKG" cat files/nova/logs/server.log | tail -n 80
[ -n "$ok" ] || { echo "FAIL: the server on the phone didn't start"; exit 1; }

set -e
echo "---- config"
curl -sf "$URL/api/config"; echo
KEY=$(adb shell run-as "$PKG" cat files/nova/desktop.key | tr -d '\r\n')
TOKEN=$(curl -sf -X POST -H "X-Nova-Desktop-Key: $KEY" "$URL/api/desktop/session" | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).token')
COOKIE="Cookie: stream_session=$TOKEN"
echo "---- signed in; search (HTTPS to the metadata services)"
curl -sf -H "$COOKIE" "$URL/api/catalog/search?q=frieren" | node -e '
  const j = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const top = j.top || [];
  console.log("results:", top.length, top.slice(0, 3).map((x) => x.title).join(" | "));
  if (!top.length) process.exit(1);'
echo "---- a write and a read back (node:sqlite)"
PROFILE=$(curl -sf -H "$COOKIE" "$URL/api/profiles" | node -pe 'const j = JSON.parse(require("fs").readFileSync(0, "utf8")); (j.profiles || j)[0].id')
curl -sf -H "$COOKIE" -H "X-Profile-Id: $PROFILE" -H 'Content-Type: application/json' -X POST "$URL/api/list" -d '{"mediaId":"anime:154587","mediaType":"anime","title":"Frieren","poster":null}' >/dev/null
curl -sf -H "$COOKIE" -H "X-Profile-Id: $PROFILE" "$URL/api/list" | node -e '
  const j = JSON.parse(require("fs").readFileSync(0, "utf8"));
  console.log("my list:", (j.items || []).map((x) => x.mediaId).join(", "));
  if (!(j.items || []).length) process.exit(1);'
echo "---- the web app"
curl -sf "$URL/" | head -c 120; echo
echo "---- plugin sandbox (child processes with Node's permission model)"
curl -sf -H "$COOKIE" -H "X-Profile-Id: $PROFILE" "$URL/api/admin/overview" | node -pe 'const s = JSON.parse(require("fs").readFileSync(0, "utf8")).server; "sandbox: " + s.sandbox + ", library: " + JSON.stringify(s.library.storage)'
echo "---- kept running in the background (foreground service)"
adb shell dumpsys activity services "$PKG" | grep -E 'ServiceRecord|isForeground' | head -n 4
adb shell dumpsys activity services "$PKG" | grep -q 'NovaServerService' || { echo "FAIL: no foreground service"; exit 1; }
adb shell input keyevent KEYCODE_HOME
sleep 15
curl -sf "$URL/healthz" >/dev/null || { echo "FAIL: the server stopped in the background"; exit 1; }
echo "still answering with the app in the background"
echo "---- FFmpeg on the phone: Dolby/DTS decoders, the AAC encoder, and a real conversion"
LIBDIR=$(adb shell dumpsys package "$PKG" | sed -n 's/.*legacyNativeLibraryDir=\(.*\)/\1/p' | head -n 1 | tr -d '\r')
case "$(adb shell getprop ro.product.cpu.abi | tr -d '\r')" in
  x86_64) SUB=x86_64 ;; arm64-v8a) SUB=arm64 ;; armeabi-v7a) SUB=arm ;; *) SUB=x86 ;;
esac
FF="$LIBDIR/$SUB/libnovaffmpeg.so"
echo "ffmpeg: $FF"
adb shell run-as "$PKG" "$FF" -hide_banner -decoders | grep -E ' (ac3|eac3|truehd|dca|flac|opus) '
adb shell run-as "$PKG" "$FF" -hide_banner -encoders | grep -E ' aac '
node -e '
  const n = 48000, b = Buffer.alloc(44 + n * 4);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 4, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(48000, 24); b.writeUInt32LE(192000, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { const v = Math.round(Math.sin(i / 20) * 8000); b.writeInt16LE(v, 44 + i * 4); b.writeInt16LE(v, 46 + i * 4); }
  require("fs").writeFileSync("/tmp/tone.wav", b);'
BYTES=$(adb shell "run-as $PKG $FF -hide_banner -loglevel error -f wav -i pipe:0 -c:a aac -b:a 128k -f mp4 -movflags frag_keyframe+empty_moov pipe:1" < /tmp/tone.wav | wc -c)
echo "converted a second of audio to AAC: $BYTES bytes"
[ "$BYTES" -gt 2000 ] || { echo "FAIL: FFmpeg on the phone didn't convert audio"; exit 1; }
echo "OK: Nova runs on the phone"
