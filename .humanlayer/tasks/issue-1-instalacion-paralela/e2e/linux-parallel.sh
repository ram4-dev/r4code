#!/bin/sh
# linux-parallel.sh <sbx-dir>
# L1 of 05 §8: T3 and R4Code side by side in one sandboxed "user" (see sandbox.sh).
# Env: R4_WT, T3_WT, ART (layout below), optional E2E_SYSROOT (see sandbox.sh).
#   $ART/t3/0.0.1/*.AppImage            T3 built from a8860fa47
#   $ART/r4/0.0.1/*.AppImage, *.deb     R4Code 0.0.1
#   $ART/r4/0.0.2/                      full R4Code 0.0.2 build output (latest-linux.yml)
#   $ART/r4-mirror/v0.0.{1,2}/          CLI archives + SHA256SUMS
# Prints PASS/FAIL per check and writes <sbx-dir>/linux-parallel.log. Exits 1 on any FAIL.
# Waits: the first launch of each AppImage extracts it (APPIMAGE_EXTRACT_AND_RUN, no FUSE in the
# sandbox); a probe on the loaded build host took 103 s to the first CDP answer, hence 180 s.
# Only PIDs captured with $! (and their /proc children) are stopped. The one exception is the app
# the updater relaunches itself (step 9): it is found by executable path, which is safe only
# because the sandbox has its own PID namespace where every process belongs to this run.
set -u

if [ "${1:-}" != "--inner" ]; then
  sbx=${1:?usage: linux-parallel.sh <sbx-dir>}
  : "${R4_WT:?}" "${T3_WT:?}" "${ART:?}"
  here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
  r4=$(CDPATH='' cd -- "$R4_WT" && pwd -P)
  case "$here" in "$r4"/*) ;; *)
    echo "linux-parallel.sh must run from inside R4_WT ($r4)" >&2
    exit 2
    ;;
  esac
  if [ -d "$sbx/home" ] && [ -n "$(ls -A "$sbx/home")" ]; then
    echo "linux-parallel.sh: $sbx/home is not empty; use a fresh sandbox directory" >&2
    exit 2
  fi
  mkdir -p "$sbx"
  status=0
  sh "$here/sandbox.sh" "$sbx" -- sh "/opt/wt/r4/${here#"$r4"/}/linux-parallel.sh" --inner 2>&1 |
    tee "$sbx/linux-parallel.log"
  grep -q '^FAIL' "$sbx/linux-parallel.log" && status=1
  grep -q '^DONE' "$sbx/linux-parallel.log" || status=1
  exit "$status"
fi

# ---------------------------------------------------------------- inside the sandbox
E2E=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
A=/opt/artifacts
R4=/opt/wt/r4
H=/home/agents
EV=/tmp/evidence
mkdir -p "$EV"
export APPIMAGE_EXTRACT_AND_RUN=1
export E2E_REPO=$R4
DRIVE="node $E2E/drive-desktop.mjs"
MOCK="$R4/scripts/mock-update-server.ts"

cur=0
fails=0
step() {
  cur=$1
  shift
  echo "== step $cur: $*"
}
ok() { echo "PASS step $cur: $*"; }
ko() {
  echo "FAIL step $cur: $*"
  fails=$((fails + 1))
}
check() {
  desc=$1
  shift
  if "$@"; then ok "$desc"; else ko "$desc"; fi
}
wait_until() {
  secs=$1
  shift
  end=$(($(date +%s) + secs))
  until "$@" >/dev/null 2>&1; do
    [ "$(date +%s)" -ge "$end" ] && return 1
    sleep 0.5
  done
}
alive() { kill -0 "$1" 2>/dev/null; }
fresh() { [ -s "$1" ] && [ "$(stat -c %Y "$1")" -ge "$2" ]; } # fresh <file> <epoch>
R4RT="$H/.r4code/userdata/server-runtime.json"
dead() { ! kill -0 "$1" 2>/dev/null; }
descendants() {
  for c in $(cat /proc/"$1"/task/*/children 2>/dev/null); do
    echo "$c"
    descendants "$c"
  done
}
stop_tree() {
  [ -n "${1:-}" ] || return 0
  tree="$1 $(descendants "$1")"
  # shellcheck disable=SC2086
  kill -TERM $tree 2>/dev/null
  wait_until 30 dead "$1"
  for p in $tree; do kill -KILL "$p" 2>/dev/null; done
  return 0
}
count_in() { # count_in <text> <files...>: total lines with <text>
  needle=$1
  shift
  n=0
  for f in "$@"; do
    [ -f "$f" ] || continue
    c=$(grep -ac -- "$needle" "$f")
    n=$((n + c))
  done
  echo "$n"
}
t3db() { count_in "$1" "$H"/.t3/userdata/statev2.sqlite*; }
r4db() { count_in "$1" "$H"/.r4code/userdata/statev2.sqlite*; }
eq() { [ "$1" = "$2" ]; }
ge1() { [ "$1" -ge 1 ]; }
drive_json() { $DRIVE "$@" 2>>"$EV/drive.err"; }
json_field() { # json_field <field>  (reads one JSON object on stdin)
  node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const v=JSON.parse(s)?.[process.argv[1]];console.log(v===undefined||v===null?"":String(v))}catch{console.log("")}})' "$1"
}
ping_ok() { $DRIVE "$1" ping >/dev/null 2>&1; }
has_text() { drive_json "$1" has-text "$2" | grep -q '"found":true'; }
no_t3_fds() { # no process in the tree of $1 has an open file under ~/.t3
  for p in $1 $(descendants "$1"); do
    ls -l /proc/"$p"/fd 2>/dev/null | grep -q "$H/.t3/" && return 1
  done
  return 0
}
child_env_ok() { # the backend (the child carrying R4CODE_HOME) must not see T3CODE_HOME
  seen=1
  for p in $(descendants "$1"); do
    envs=$(tr '\0' '\n' <"/proc/$p/environ" 2>/dev/null)
    printf '%s\n' "$envs" | grep -q '^R4CODE_HOME=' || continue
    seen=0
    printf '%s\n' "$envs" | grep -q '^T3CODE_HOME=' && return 1
  done
  return "$seen"
}
env_report() { # lists descendants that still carry T3 variables (Electron helpers inherit them)
  for p in $(descendants "$1"); do
    vars=$(tr '\0' '\n' <"/proc/$p/environ" 2>/dev/null | grep -oE '^(T3CODE_HOME|T3_BOOT_SERVICE_UNIT|T3_SERVICE_LAUNCHER_CONTEXT|R4CODE_HOME)=' | tr -d = | tr '\n' ' ')
    [ -n "$vars" ] && echo "INFO step $cur env: pid $p $(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null | cut -c1-80) :: $vars"
  done
  return 0
}

XPID=
T3PID=
R4PID=
MOCK_CLI=
MOCK_DESK=
cleanup() {
  stop_tree "$R4PID"
  stop_tree "$T3PID"
  stop_tree "$MOCK_CLI"
  stop_tree "$MOCK_DESK"
  stop_tree "$XPID"
}
trap cleanup EXIT

T3_SRC=$(ls "$A"/t3/0.0.1/*.AppImage 2>/dev/null | head -1)
R4_SRC=$(ls "$A"/r4/0.0.1/*.AppImage 2>/dev/null | head -1)
R4_DEB=$(ls "$A"/r4/0.0.1/*.deb 2>/dev/null | head -1)
echo "T3 AppImage: $T3_SRC"
echo "R4 AppImage: $R4_SRC"
echo "R4 deb:      $R4_DEB"
[ -n "$T3_SRC" ] && [ -n "$R4_SRC" ] || {
  echo "FAIL step 0: missing AppImages under $A"
  exit 1
}

# ---------------------------------------------------------------- 1
step 1 "Xvfb"
Xvfb :99 -screen 0 1440x900x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
XPID=$!
check "Xvfb :99 is up (pid $XPID)" wait_until 15 test -S /tmp/.X11-unix/X99

# ---------------------------------------------------------------- 2
step 2 "CHK-LICENSE and CHK-BUNDLE"
mkdir -p /tmp/x-r4 && (cd /tmp/x-r4 && "$R4_SRC" --appimage-extract >/dev/null 2>&1)
X=/tmp/x-r4/squashfs-root
check "AppImage resources/LICENSE equals repo LICENSE" cmp -s "$R4/LICENSE" "$X/resources/LICENSE"
CLI1="$A/r4-mirror/v0.0.1/t3-0.0.1-linux-x64.tar.gz"
check "CLI archive has a top-level LICENSE" sh -c "tar -tzf '$CLI1' | grep -qE '^[^/]+/LICENSE\$'"
if [ -n "$R4_DEB" ]; then
  check "deb has /usr/share/doc/r4code/copyright" sh -c "dpkg-deb -c '$R4_DEB' | grep -q /usr/share/doc/r4code/copyright"
else
  ko "no .deb under $A/r4/0.0.1"
fi
hits=$(grep -caE 'ingest\.t3\.codes|relay\.t3\.codes|clerk\.t3\.codes' "$X/resources/app.asar")
check "app.asar has no ingest/relay/clerk.t3.codes (found $hits)" eq "$hits" 0
other=$(grep -rlaE 'ingest\.t3\.codes|relay\.t3\.codes|clerk\.t3\.codes' "$X/resources" 2>/dev/null | head -5 | tr '\n' ' ')
echo "INFO step 2: other files under resources/ naming those hosts: ${other:-none}"
rm -rf /tmp/x-r4

# ---------------------------------------------------------------- 3
step 3 "both desktops open side by side (CA-1)"
mkdir -p "$H/Applications" /tmp/proj-t3 /tmp/proj-r4 /tmp/proj-env /tmp/proj-alt
cp "$T3_SRC" "$H/Applications/" && cp "$R4_SRC" "$H/Applications/"
T3_APP="$H/Applications/$(basename "$T3_SRC")"
R4_APP="$H/Applications/$(basename "$R4_SRC")"
chmod +x "$T3_APP" "$R4_APP"
"$T3_APP" --no-sandbox --remote-debugging-port=9301 >/tmp/t3-desktop.log 2>&1 &
T3PID=$!
check "T3 answers over CDP 9301" wait_until 180 ping_ok 9301
r4_start=$(date +%s)
"$R4_APP" --no-sandbox --remote-debugging-port=9302 >/tmp/r4-desktop.log 2>&1 &
R4PID=$!
check "R4Code answers over CDP 9302" wait_until 180 ping_ok 9302
check "~/.t3/bin/t3 written by T3" wait_until 60 test -x "$H/.t3/bin/t3"
check "~/.r4code/bin/r4code written by R4Code" wait_until 60 test -x "$H/.r4code/bin/r4code"
check "T3 backend ready (~/.t3/userdata/server-runtime.json)" wait_until 180 test -s "$H/.t3/userdata/server-runtime.json"
check "R4Code backend ready (~/.r4code/userdata/server-runtime.json)" wait_until 180 test -s "$H/.r4code/userdata/server-runtime.json"
echo "INFO step 3: T3 runtime: $(cat "$H/.t3/userdata/server-runtime.json" 2>&1)"
echo "INFO step 3: R4 runtime: $(cat "$H/.r4code/userdata/server-runtime.json" 2>&1)"
check "both desktop processes alive (T3 $T3PID, R4 $R4PID)" sh -c "kill -0 $T3PID && kill -0 $R4PID"
check "T3 still answers after R4Code opened" ping_ok 9301
T3PID_BEFORE=$T3PID
drive_json 9301 screenshot "$EV/step3-t3.png" >/dev/null
drive_json 9302 screenshot "$EV/step3-r4.png" >/dev/null

# ---------------------------------------------------------------- 4
step 4 "projects (CA-2, CA-3)"
check "R4Code starts with no T3 projects in its base" eq "$(r4db T3-PROJ)" 0
check "t3 project add T3-PROJ" "$H/.t3/bin/t3" project add /tmp/proj-t3 --title T3-PROJ
check "r4code project add R4-PROJ" "$H/.r4code/bin/r4code" project add /tmp/proj-r4 --title R4-PROJ

# ---------------------------------------------------------------- 5
step 5 "data stays separate (CA-2, CA-3)"
check "R4-PROJ in the R4Code base" ge1 "$(r4db R4-PROJ)"
check "T3-PROJ in the T3 base" ge1 "$(t3db T3-PROJ)"
check "R4-PROJ not in the T3 base" eq "$(t3db R4-PROJ)" 0
check "T3-PROJ not in the R4Code base" eq "$(r4db T3-PROJ)" 0
# The sidebar lists threads, not bare projects, so the bases are the source of truth; the page
# text is only checked for the other app's project (screenshots are kept as evidence).
check "R4Code window never shows T3-PROJ" sh -c "! $DRIVE 9302 has-text T3-PROJ 2>/dev/null | grep -q '\"found\":true'"
check "T3 window never shows R4-PROJ" sh -c "! $DRIVE 9301 has-text R4-PROJ 2>/dev/null | grep -q '\"found\":true'"
drive_json 9302 screenshot "$EV/step5-r4.png" >/dev/null
drive_json 9301 screenshot "$EV/step5-t3.png" >/dev/null
echo "INFO step 5: ~/.config = $(ls -A "$H/.config" | tr '\n' ' ')"
check "~/.config has t3code-v2 and r4code" sh -c "test -d '$H/.config/t3code-v2' && test -d '$H/.config/r4code'"
ls_r4="$H/.config/r4code/Local State"
if [ -f "$ls_r4" ]; then
  born=$(stat -c %W "$ls_r4")
  [ "$born" -gt 0 ] || born=$(stat -c %Y "$ls_r4")
  check "r4code Local State created after R4Code started ($born >= $r4_start)" test "$born" -ge "$r4_start"
  check "r4code Local State is not a copy of T3's" sh -c "! cmp -s '$ls_r4' '$H/.config/t3code-v2/Local State'"
else
  ok "r4code has no Local State (nothing copied)"
fi
check "no R4Code process has files open under ~/.t3" no_t3_fds "$R4PID"
check "R4Code children carry R4CODE_HOME and not T3CODE_HOME" child_env_ok "$R4PID"

# ---------------------------------------------------------------- 6
step 6 "inherited T3 variables do not redirect R4Code (CA-4)"
check "r4code project add ENV-PROJ under T3CODE_HOME/T3_BOOT_SERVICE_UNIT/T3_SERVICE_LAUNCHER_CONTEXT" \
  env T3CODE_HOME="$H/.t3" T3_BOOT_SERVICE_UNIT=t3code.service T3_SERVICE_LAUNCHER_CONTEXT=x \
  "$H/.r4code/bin/r4code" project add /tmp/proj-env --title ENV-PROJ
check "ENV-PROJ in the R4Code base" ge1 "$(r4db ENV-PROJ)"
check "ENV-PROJ not in the T3 base" eq "$(t3db ENV-PROJ)" 0

# ---------------------------------------------------------------- 7
step 7 "URL schemes (CA-6)"
t3h=$(xdg-mime query default x-scheme-handler/t3code 2>&1)
r4h=$(xdg-mime query default x-scheme-handler/r4code 2>&1)
echo "INFO step 7: t3code -> '$t3h'; r4code -> '$r4h'"
check "t3code:// still belongs to T3 ($t3h)" sh -c "[ -n '$t3h' ] && ! printf %s '$t3h' | grep -qi r4code"
check "r4code:// is io.github.ram4dev.R4Code.desktop" eq "$r4h" io.github.ram4dev.R4Code.desktop

# ---------------------------------------------------------------- 8
step 8 "CLI next to t3 (CA-9, CA-10)"
echo "INFO step 8: t3 cli-install -> $(drive_json 9301 cli-install)"
echo "INFO step 8: r4 cli-install -> $(drive_json 9302 cli-install)"
check "~/.local/bin/t3 -> ~/.t3/bin/t3" eq "$(readlink "$H/.local/bin/t3")" "$H/.t3/bin/t3"
check "~/.local/bin/r4code -> ~/.r4code/bin/r4code" eq "$(readlink "$H/.local/bin/r4code")" "$H/.r4code/bin/r4code"
t3_sha_before=$(sha256sum "$H/.local/bin/t3" | cut -d' ' -f1)
t3_ver_before=$("$H/.local/bin/t3" --version 2>&1)
t3_names_before=$(find "$H/.t3" -maxdepth 1 | sort)
t3_bin_before=$(ls -A "$H/.t3/bin" | sort)
echo "INFO step 8: t3 --version = $t3_ver_before"
T3CODE_DESKTOP_MOCK_UPDATE_SERVER_ROOT="$A/r4-mirror" T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT=8765 \
  node "$MOCK" >/tmp/mock-cli.log 2>&1 &
MOCK_CLI=$!
check "CLI mirror up on 8765" wait_until 30 curl -fsS -o /dev/null http://127.0.0.1:8765/v0.0.1/SHA256SUMS
check "install.sh 0.0.1 from the mirror" \
  env T3CODE_RELEASE_BASE_URL=http://127.0.0.1:8765 T3CODE_VERSION=0.0.1 sh "$R4/scripts/install.sh"
r4v=$(r4code --version 2>&1)
check "r4code --version = 0.0.1 ($r4v)" sh -c "printf %s '$r4v' | grep -q '0\.0\.1'"
check "r4code --help names r4code" sh -c "r4code --help 2>&1 | head -5 | grep -q r4code"
check "t3 --version unchanged" eq "$("$H/.local/bin/t3" --version 2>&1)" "$t3_ver_before"
check "~/.local/bin/t3 unchanged" eq "$(sha256sum "$H/.local/bin/t3" | cut -d' ' -f1)" "$t3_sha_before"
R4CODE_HOME=/tmp/alt r4code project add /tmp/proj-alt --title ALT-PROJ >/tmp/alt-add.log 2>&1
check "R4CODE_HOME=/tmp/alt writes to /tmp/alt" ge1 "$(count_in ALT-PROJ /tmp/alt/userdata/statev2.sqlite*)"
check "ALT-PROJ not in ~/.r4code" eq "$(r4db ALT-PROJ)" 0
r4code project add --base-dir /tmp/alt2 /tmp/proj-alt --title ALT2-PROJ >/tmp/alt2-add.log 2>&1
check "--base-dir /tmp/alt2 writes to /tmp/alt2" ge1 "$(count_in ALT2-PROJ /tmp/alt2/userdata/statev2.sqlite*)"

# ---------------------------------------------------------------- 9
step 9 "desktop AppImage update 0.0.1 -> 0.0.2 (CA-14, CA-4 desktop)"
t3_app_sha=$(sha256sum "$T3_APP" | cut -d' ' -f1)
t3_cache_before=$(ls -A "$H/.cache/t3code-updater" 2>&1)
r4_app_sha=$(sha256sum "$R4_APP" | cut -d' ' -f1)
stop_tree "$R4PID"
check "R4Code 0.0.1 closed" dead "$R4PID"
R4PID=
T3CODE_DESKTOP_MOCK_UPDATE_SERVER_ROOT="$A/r4/0.0.2" T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT=3999 \
  node "$MOCK" >/tmp/mock-desktop.log 2>&1 &
MOCK_DESK=$!
check "desktop feed up on 3999" wait_until 30 curl -fsS -o /dev/null http://127.0.0.1:3999/latest-linux.yml
t=$(date +%s)
env T3CODE_DESKTOP_MOCK_UPDATES=1 T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT=3999 \
  T3CODE_HOME="$H/.t3" T3_BOOT_SERVICE_UNIT=t3code.service T3_SERVICE_LAUNCHER_CONTEXT=x \
  "$R4_APP" --no-sandbox --remote-debugging-port=9302 >/tmp/r4-desktop-2.log 2>&1 &
R4PID=$!
check "R4Code relaunched with T3 variables answers on 9302" wait_until 180 ping_ok 9302
check "R4Code backend ready again" wait_until 180 fresh "$R4RT" "$t"
check "R4Code (T3 variables inherited) backend: R4CODE_HOME, no T3CODE_HOME" child_env_ok "$R4PID"
env_report "$R4PID"
check "R4Code (T3 variables inherited) opens nothing under ~/.t3" no_t3_fds "$R4PID"
echo "INFO step 9: state before = $(drive_json 9302 state)"
echo "INFO step 9: check -> $(drive_json 9302 check)"
avail() { [ "$(drive_json 9302 state | json_field availableVersion)" = 0.0.2 ]; }
check "0.0.2 offered" wait_until 60 avail
echo "INFO step 9: download -> $(drive_json 9302 download | head -c 400)"
downloaded() { [ "$(drive_json 9302 state | json_field status)" = downloaded ]; }
check "0.0.2 downloaded" wait_until 240 downloaded
echo "INFO step 9: state downloaded = $(drive_json 9302 state | head -c 400)"
install_at=$(date +%s)
echo "INFO step 9: install -> $(drive_json 9302 install 0.0.2 | head -c 400)"
check "R4Code 0.0.1 quit to install" wait_until 90 dead "$R4PID"
R4PID=
app_changed() { [ "$(sha256sum "$R4_APP" | cut -d' ' -f1)" != "$r4_app_sha" ]; }
check "AppImage in ~/Applications replaced" wait_until 90 app_changed
# The updater relaunches the app without our flags; find it in this PID namespace (see header).
relaunched() {
  for d in /proc/[0-9]*; do
    exe=$(readlink "$d/exe" 2>/dev/null) || continue
    case "$exe" in */appimage_extracted_*/r4code) ;; *) continue ;; esac
    tr '\0' ' ' <"$d/cmdline" | grep -q -- '--type=' && continue
    echo "${d#/proc/}"
    return 0
  done
  return 1
}
check "updater relaunched R4Code by itself" wait_until 90 relaunched
RELAUNCHED=$(relaunched)
echo "INFO step 9: relaunched pid = $RELAUNCHED"
stop_tree "$RELAUNCHED"
t=$(date +%s)
"$R4_APP" --no-sandbox --remote-debugging-port=9302 >/tmp/r4-desktop-3.log 2>&1 &
R4PID=$!
check "updated R4Code answers on 9302" wait_until 180 ping_ok 9302
check "updated R4Code backend ready" wait_until 180 fresh "$R4RT" "$t"
echo "INFO step 9: R4 runtime: $(cat "$R4RT" 2>&1)"
cv=$(drive_json 9302 state | json_field currentVersion)
check "currentVersion = 0.0.2 ($cv)" eq "$cv" 0.0.2
check "R4-PROJ intact after the update" ge1 "$(r4db R4-PROJ)"
check "T3 AppImage unchanged" eq "$(sha256sum "$T3_APP" | cut -d' ' -f1)" "$t3_app_sha"
check "~/.cache/t3code-updater unchanged" eq "$(ls -A "$H/.cache/t3code-updater" 2>&1)" "$t3_cache_before"
check "T3 still running with the same PID" sh -c "kill -0 $T3PID_BEFORE"
grep -E 'latest-linux|AppImage' /tmp/mock-desktop.log | tail -5 | sed 's/^/INFO step 9 mock: /'
drive_json 9302 screenshot "$EV/step9-r4-0.0.2.png" >/dev/null

# ---------------------------------------------------------------- 10
step 10 "CLI update 0.0.1 -> 0.0.2 (CA-16)"
check "r4code update 0.0.2 --yes" env T3CODE_RELEASE_BASE_URL=http://127.0.0.1:8765 r4code update 0.0.2 --yes
r4v=$(r4code --version 2>&1)
check "r4code --version = 0.0.2 ($r4v)" sh -c "printf %s '$r4v' | grep -q '0\.0\.2'"
vers=$(ls -A "$H/.r4code/runtime/versions" 2>&1 | tr '\n' ' ')
check "runtime/versions has 0.0.1 and 0.0.2 ($vers)" sh -c "test -d '$H/.r4code/runtime/versions/0.0.1' && test -d '$H/.r4code/runtime/versions/0.0.2'"
check "t3 --version unchanged" eq "$("$H/.local/bin/t3" --version 2>&1)" "$t3_ver_before"
check "no ~/.t3/runtime created" test ! -e "$H/.t3/runtime"

# ---------------------------------------------------------------- 11
step 11 "r4code uninstall (CA-18)"
check "r4code uninstall --yes" r4code uninstall --yes
check "~/.local/bin/r4code removed" sh -c "test ! -e '$H/.local/bin/r4code' && test ! -L '$H/.local/bin/r4code'"
check "~/.r4code/runtime removed" test ! -e "$H/.r4code/runtime"
check "~/.r4code/userdata kept" test -d "$H/.r4code/userdata"
check "~/.local/bin/t3 unchanged" eq "$(sha256sum "$H/.local/bin/t3" | cut -d' ' -f1)" "$t3_sha_before"
check "~/.t3 top-level names unchanged" eq "$(find "$H/.t3" -maxdepth 1 | sort)" "$t3_names_before"
check "~/.t3/bin unchanged" eq "$(ls -A "$H/.t3/bin" | sort)" "$t3_bin_before"

# ---------------------------------------------------------------- 12
step 12 "remove the desktop and its data (CA-19)"
stop_tree "$R4PID"
R4PID=
rm -f "$R4_APP"
rm -f "$H"/.local/share/applications/io.github.ram4dev.R4Code*.desktop
rm -rf "$H/.local/share/io.github.ram4dev.R4Code" "$H/.config/r4code" "$H/.cache/r4code-updater" "$H/.r4code"
left=$(find "$H" \( -path '*r4code*' -o -path '*R4Code*' \) 2>/dev/null)
[ -z "$left" ] || printf '%s\n' "$left" | sed 's/^/INFO step 12 left: /'
check "no R4Code path left in the home" test -z "$left"
mentions=$(grep -rls 'r4code\|R4Code' "$H/.config/mimeapps.list" "$H/.local/share/applications" 2>/dev/null | tr '\n' ' ')
echo "INFO step 12: files that still mention r4code (content, not paths): ${mentions:-none}"
check "T3 still answers on 9301" ping_ok 9301
check "T3-PROJ still in the T3 base" ge1 "$(t3db T3-PROJ)"
check "T3 kept its PID through the whole run" sh -c "kill -0 $T3PID_BEFORE"
drive_json 9301 screenshot "$EV/step12-t3.png" >/dev/null

# ---------------------------------------------------------------- 13
step 13 "stop everything by PID"
cleanup
trap - EXIT
echo "SUMMARY: $fails failure(s)"
echo DONE
