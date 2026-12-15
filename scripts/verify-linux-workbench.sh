#!/usr/bin/env bash
# The DEB test installs a system package. Never run it on a developer machine.
set -euo pipefail
if [[ ${GITHUB_ACTIONS:-} != true || ${AITER_RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${RUNNER_OS:-} != Linux || ${RUNNER_TEMP:-} != /* || $(uname -sm) != "Linux x86_64" ]]; then
  echo "Linux package verification requires a GitHub-hosted Linux x64 runner" >&2
  exit 1
fi

cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
shopt -s nullglob
bundles=("$PWD"/src-tauri/target/{,x86_64-unknown-linux-gnu/}release/bundle)
debs=()
images=()
for root in "${bundles[@]}"; do
  debs+=("$root"/deb/*_"$version"_*.deb)
  images+=("$root"/appimage/*_"$version"_*.AppImage)
done
if (( ${#debs[@]} != 1 || ${#images[@]} != 1 )); then
  echo "Expected one DEB and one AppImage for $version" >&2
  exit 1
fi
sha256sum "${debs[0]}" "${images[0]}"
package=$(dpkg-deb -f "${debs[0]}" Package)
[[ $package == aiter && $(dpkg-deb -f "${debs[0]}" Architecture) == amd64 ]]
if dpkg-query -W "$package" >/dev/null 2>&1 || command -v aiter >/dev/null; then
  echo "Refusing to replace a pre-existing Aiter installation" >&2
  exit 1
fi

temp=$(mktemp -d "$RUNNER_TEMP/aiter-linux-XXXXXXXX")
installed=false
cleanup() {
  local result=$?
  if [[ $installed == true ]]; then
    sudo -n dpkg --purge "$package" || result=1
  fi
  rm -rf -- "$temp"
  exit "$result"
}
trap cleanup EXIT

# Every artifact gets a fresh X server, bus, and isolated profile. A lone native
# window is insufficient: WebKit must dispatch a command in each workbench.
probe() (
  local format=$1 executable=$2
  umask 077
  export HOME="$temp/$format"
  export XDG_CONFIG_HOME="$HOME/config" XDG_DATA_HOME="$HOME/data" XDG_CACHE_HOME="$HOME/cache"
  export TMPDIR="$HOME/tmp" XDG_RUNTIME_DIR="$HOME/run" GDK_BACKEND=x11 LANG=C.UTF-8
  export AITER_DATA_DIR="$XDG_DATA_HOME/com.sliver.aiter.desktop"
  unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS XAUTHORITY XDG_DATA_DIRS
  unset AITER_OMNI_TOKEN AITER_OMNI_ENDPOINT AITER_WINDOW_LABEL AITER_PANE_ID
  mkdir -m 700 -p "$TMPDIR" "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$AITER_DATA_DIR"
  cd "$HOME"
  echo "Testing $format on an isolated X11 display"
  timeout --kill-after=10s 120s dbus-run-session -- xvfb-run -a -s '-screen 0 1440x900x24' \
    bash -s -- "$executable" <<'PROBE'
set -euo pipefail
openbox --sm-disable &
wm=$!
timeout --kill-after=5s 110s "$1" --scratch &
app=$!
stop() {
  kill -TERM "$app" "$wm" 2>/dev/null || true
  wait "$app" "$wm" 2>/dev/null || true
}
trap stop EXIT
find_window() {
  local title=$1 matches
  for ((i=0; i<100; i++)); do
    kill -0 "$app" || return 1
    matches=$(xdotool search --onlyvisible --name "$title" || true)
    if [[ $matches =~ ^[0-9]+$ ]]; then
      echo "$matches"
      return 0
    fi
    sleep 0.2
  done
  echo "Expected exactly one visible window matching $title" >&2
  return 1
}
palette() {
  local id=$1 query=$2
  echo "Checking command palette in $(xdotool getwindowname "$id")"
  timeout 5s xdotool windowactivate --sync "$id"
  # A native title can appear before the JavaScript shortcut handler is ready.
  # Round-trip the filter through this display's clipboard before submitting.
  for ((i=0; i<10; i++)); do
    printf 'waiting' | xclip -selection clipboard
    xdotool key --clearmodifiers Escape ctrl+shift+p
    sleep 0.3
    xdotool type --delay 30 "$query"
    xdotool key ctrl+a ctrl+c
    sleep 0.15
    if [[ $(timeout 2s xclip -selection clipboard -o 2>/dev/null || true) == "$query" ]]; then
      xdotool key Return
      return 0
    fi
    sleep 0.25
  done
  echo "Window $id did not handle the command palette query $query" >&2
  return 1
}
wait_for_focus() {
  local id=$1
  for ((i=0; i<40; i++)); do
    if [[ $(xdotool getactivewindow) == "$id" ]]; then return 0; fi
    sleep 0.2
  done
  echo "Expected application to focus window $id" >&2
  return 1
}
main=$(find_window '^Aiter .+ .+$')
palette "$main" datagrip
database=$(find_window '^Aiter .+ Database$')
[[ $database != "$main" ]]
palette "$database" bastion
ssh=$(find_window '^Aiter .+ SSH$')
[[ $ssh != "$main" && $ssh != "$database" ]]
palette "$ssh" datagrip
wait_for_focus "$database"
xdotool key alt+F4
for ((i=0; i<40; i++)); do
  if ! xdotool search --onlyvisible --name '^Aiter .+ Database$' >/dev/null; then break; fi
  sleep 0.2
done
if xdotool search --onlyvisible --name '^Aiter .+ Database$' >/dev/null; then
  echo 'Database window did not close' >&2
  exit 1
fi
palette "$main" datagrip
reopened=$(find_window '^Aiter .+ Database$')
[[ $reopened != "$database" ]]
palette "$reopened" bastion
wait_for_focus "$ssh"
kill -0 "$app"
echo "Main window, database close/reopen and SSH keyboard interaction passed"
PROBE
)

# Run the AppImage first so an installed DEB cannot supply missing files.
APPIMAGE_EXTRACT_AND_RUN=1 probe appimage "${images[0]}"
installed=true
sudo -n dpkg --install "${debs[0]}"
for binary in aiter aiter-mcp aiter-ctl aiter-kvm; do
  test -x "/usr/bin/$binary"
done
probe deb /usr/bin/aiter
