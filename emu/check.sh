#!/usr/bin/env bash
# Builds the mobile app, opens it on an Android emulator with sample data and takes screenshots.
# Run it through anchor from the repository root. The screenshots land in emu/out/. Delete that
# folder first, because files from earlier runs stay in it.
#
#   anchor --type large --kvm --fetch emu/out -- bash emu/check.sh [options]
#
#   --scenes a,b     which of threads, thread, review, terminal, environments (default: all)
#   --link PATH      also capture this deep link, for example settings/appearance. Repeatable.
#                    {thread} stands for the sample thread, as in '{thread}/files'.
#   --light          light appearance instead of dark
#   --skip-build     on a lease, reuse the APK from the last run. Only for changes to TypeScript.
#
# The data comes from three throwaway T3 servers that upstream's store screenshots also use.
# No account, phone or real server is involved. The environments scene adds made-up cloud rows.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

usage() { sed -n '2,/^set /{/^set /d;s/^# \{0,1\}//;p}' "${BASH_SOURCE[0]}"; }
ALL_SCENES=threads,thread,review,terminal,environments
scenes=$ALL_SCENES night=yes build=yes links=()
while (($#)); do
  case "$1" in
    --scenes) scenes="${2:?--scenes needs a list}"; shift ;;
    --link) links+=("${2:?--link needs a path}"); shift ;;
    --light) night=no ;;
    --skip-build) build=no ;;
    -h | --help) usage; exit 0 ;;
    *) echo "emu: unknown option $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
IFS=, read -ra scenes <<< "$scenes"
for scene in "${scenes[@]}"; do
  [[ ",$ALL_SCENES," == *",$scene,"* ]] || { echo "emu: unknown scene '$scene'" >&2; exit 2; }
done
for link in "${links[@]}"; do
  [[ "$link" =~ ^[A-Za-z0-9/_.?=\&%:{}-]+$ ]] || { echo "emu: bad link '$link'" >&2; exit 2; }
done

if [[ ! -e /dev/kvm || ! -x "${ANDROID_HOME:-}/emulator/emulator" ]]; then
  echo "emu: no Android emulator here. Run: anchor --type large --kvm --fetch emu/out -- bash emu/check.sh" >&2
  exit 2
fi

ROOT=$PWD
OUT=$ROOT/emu/out
APK=$ROOT/apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk
PKG=com.t3tools.t3code.preview
SCHEME=t3code-preview
METRO_PORT=8199
WORK=$(mktemp -d)
export APP_VARIANT=preview EXPO_NO_GIT_STATUS=1 EXPO_NO_TELEMETRY=1 CI=1
# The default policy fingerprints the native project each time Metro answers the app.
export MOBILE_VERSION_POLICY=appVersion
rm -rf "$OUT"
mkdir -p "$OUT"

# A wedged emulator can leave an adb command waiting forever.
adb() { timeout 180 "$ANDROID_HOME/platform-tools/adb" "$@"; }

pids=()
finish() {
  local code=$?
  trap - EXIT
  if ((code != 0)); then
    echo "emu: FAILED at: $step (exit $code, after ${SECONDS}s). Logs are in emu/out/." >&2
    if adb get-state > /dev/null 2>&1; then
      adb exec-out screencap -p > "$OUT/failure.png" || true
      adb logcat -d -t 2000 > "$OUT/logcat.log" || true
    fi
  fi
  adb emu kill > /dev/null 2>&1 || true
  if ((${#pids[@]})); then
    kill "${pids[@]}" 2> /dev/null || true
    (sleep 20; kill -9 "${pids[@]}") > /dev/null 2>&1 &
    wait "${pids[@]}" 2> /dev/null || true
  fi
  rm -rf "$WORK"
  exit "$code"
}
step=setup
trap finish EXIT

begin() { step=$1; echo "emu: $step (at ${SECONDS}s)"; }
fail() { echo "emu: $1" >&2; exit 1; }

# Retries a command every second until it succeeds.
wait_for() {
  local seconds=$1 what=$2 deadline=$((SECONDS + $1))
  shift 2
  while ((SECONDS < deadline)); do
    "$@" > /dev/null 2>&1 && return 0
    sleep 1
  done
  fail "timed out after ${seconds}s waiting for $what"
}

# The sample servers need the Node.js version in package.json. This is the same download, in the
# same place, as in .github/fork/check-sync.sh.
use_node() {
  local version name dir
  version="v$(node -p 'require("./package.json").engines.node')"
  [[ "$(node --version)" == "$version" ]] && return
  name="node-$version-linux-x64"
  dir="$HOME/.cache/check-sync"
  if [[ ! -x "$dir/$name/bin/node" ]]; then
    mkdir -p "$dir"
    curl -fsSL --retry 3 --max-time 300 -o "$dir/$name.tar.xz" "https://nodejs.org/dist/$version/$name.tar.xz"
    curl -fsSL --retry 3 "https://nodejs.org/dist/$version/SHASUMS256.txt" |
      grep " $name.tar.xz\$" | (cd "$dir" && sha256sum --check --quiet)
    tar -xJf "$dir/$name.tar.xz" -C "$dir"
  fi
  export PATH="$dir/$name/bin:$PATH"
}
use_node

if [[ "$build" == yes ]]; then
  begin "build the x86_64 debug APK"
  built=yes
  # With separate Kotlin daemons the build runs out of memory at 16 GB.
  (
    cd apps/mobile &&
      node node_modules/expo/bin/cli prebuild --clean --platform android &&
      cd android &&
      ./gradlew app:assembleDebug --console=plain -PreactNativeArchitectures=x86_64 \
        --max-workers=4 -Pkotlin.compiler.execution.strategy=in-process
  ) > "$OUT/build.log" 2>&1 || built=no
  # The idle Gradle daemon would keep memory that the emulator needs.
  (cd apps/mobile/android && ./gradlew --stop) > /dev/null 2>&1 || true
  [[ "$built" == yes ]] || { tail -40 "$OUT/build.log"; exit 1; }
fi
[[ -f "$APK" ]] || fail "there is no APK to reuse. Run again without --skip-build."

begin "start the emulator"
# An interrupted run on the same lease can leave its processes behind.
adb emu kill > /dev/null 2>&1 || true
pkill -9 -f 'qemu-system|emulator -avd|expo/bin/cli start|emu/sample-servers.ts|apps/server/src/bin.ts serve' || true
rm -rf /tmp/t3-emu-*
rm -f "$HOME/.android/avd/phone.avd/"*.lock
"$ANDROID_HOME/emulator/emulator" -avd phone -no-window -no-audio -no-boot-anim -no-snapshot \
  -wipe-data -gpu swiftshader_indirect -memory 2500 > "$OUT/emulator.log" 2>&1 &
pids+=($!)
(cd apps/mobile && EXPO_PUBLIC_SHOWCASE=1 exec node node_modules/expo/bin/cli start \
  --dev-client --localhost --port "$METRO_PORT") > "$OUT/metro.log" 2>&1 &
pids+=($!)

booted() { [[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" == 1 ]]; }
wait_for 300 "the emulator to boot" booted
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
adb shell cmd uimode night "$night"
adb shell settings put system screen_off_timeout 1800000
for setting in window_animation_scale transition_animation_scale animator_duration_scale; do
  adb shell settings put global "$setting" 0
done

begin "install the app"
adb install -r "$APK"
adb shell pm grant "$PKG" android.permission.POST_NOTIFICATIONS
adb reverse "tcp:$METRO_PORT" "tcp:$METRO_PORT"

begin "bundle the JavaScript"
wait_for 120 "Metro" curl -fsS --max-time 5 "http://127.0.0.1:$METRO_PORT/status"
# Metro keeps one bundle per set of options, so build the one its manifest tells the app to load.
bundle=$(curl -fsS --max-time 120 -H 'expo-platform: android' -H 'accept: application/json' \
  "http://127.0.0.1:$METRO_PORT/" | node -p 'JSON.parse(fs.readFileSync(0, "utf8")).launchAsset.url')
curl -fsS --max-time 600 -o /dev/null "$bundle" || { tail -40 "$OUT/metro.log"; exit 1; }

begin "start the sample servers"
node emu/sample-servers.ts "$WORK/pairing" > "$OUT/servers.log" 2>&1 &
servers=$!
pids+=("$servers")
servers_done() { [[ -f "$WORK/pairing" ]] || ! kill -0 "$servers"; }
wait_for 600 "the sample servers" servers_done
[[ -f "$WORK/pairing" ]] || { tail -20 "$OUT/servers.log"; exit 1; }
{ read -r pairing; read -r environment; } < "$WORK/pairing"

in_app() { adb shell "run-as $PKG sh -c '$1'"; }
# Any further arguments become string extras for the app's first screen.
launch() {
  adb shell "am start -W -a android.intent.action.VIEW -d '$SCHEME://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A$METRO_PORT%3FdisableOnboarding%3D1&disableOnboarding=1&disableFab=1&disableAutoLaunch=1' $* $PKG" > /dev/null
}
shot() {
  adb exec-out screencap -p > "$OUT/$1.png"
  echo "emu: captured emu/out/$1.png"
}

begin "capture the scenes"
launch --es showcasePairingUrl "$pairing" --es showcaseScene "${scenes[0]}"
ready() { [[ "$(in_app 'cat files/t3-showcase-ready' | tr -d '\r')" == "$1" ]]; }
for scene in "${scenes[@]}"; do
  in_app "mkdir -p files && rm -f files/t3-showcase-ready && printf %s $scene > files/t3-showcase-scene"
  wait_for 300 "the $scene scene" ready "$scene"
  sleep 5
  shot "$scene"
done

if ((${#links[@]})); then
  begin "capture the links"
  # The app returns to the last scene it was asked for, so restart it without one.
  adb shell am force-stop "$PKG"
  in_app 'rm -f files/t3-showcase-scene files/t3-showcase-ready'
  adb logcat -b main -c
  launch
  app_running() { adb logcat -d -s ReactNativeJS | grep 'Running "main"'; }
  wait_for 120 "the app to restart" app_running
  sleep 8
  for link in "${links[@]}"; do
    target=${link//\{thread\}/threads/$environment/remote-command-center}
    adb shell "am start -W -a android.intent.action.VIEW -d '$SCHEME://$target' $PKG" > /dev/null
    sleep 8
    name=${link//[^A-Za-z0-9]/-}
    shot "link-${name#-}"
  done
fi

step="check for crashes"
# The first pattern is a Java crash and the second a native one. Other apps' crashes don't count.
adb logcat -b crash -d > "$OUT/crash.log"
if grep -E -B2 -A15 "Process: $PKG|>>> $PKG" "$OUT/crash.log"; then fail "the app crashed"; fi
echo "emu: done in ${SECONDS}s. Look at the screenshots in emu/out/ before you report them."
