#!/bin/sh
# cold-start.sh <variant> <runs>     variant: t3-desktop | r4-desktop | t3-cli | r4-cli
# L2 of 05 §8 (CA-23). Every run gets a brand-new sandbox (empty home, see sandbox.sh).
# Env: R4_WT, T3_WT, ART, optional E2E_SYSROOT, COLD_DIR (where the per-run sandboxes and logs
# go; default $ART/../cold-start).
#   desktop: the AppImage is extracted first (not timed), then the wall time of
#            `xvfb-run -a node <wt>/scripts/smoke-desktop-app.ts --executable <app>` is measured.
#            The smoke script comes from the variant's own worktree.
#   cli:     the CLI archive is extracted first (not timed), then the time from spawning
#            `T3CODE_PORT=<p> T3CODE_NO_BROWSER=1 <launcher>` to the first successful
#            `curl http://127.0.0.1:<p>/` (polled every 50 ms, 60 s cap) is measured.
# Prints `variant,run,ms` per run, then `variant,median,ms` and `variant,max,ms`.
set -u

if [ "${1:-}" = "--inner" ]; then
  variant=$2
  kind=${variant#*-}
  side=${variant%%-*}
  A=/opt/artifacts
  now_ns() { date +%s%N; }
  if [ "$kind" = desktop ]; then
    app=$(ls "$A/$side/0.0.1/"*.AppImage | head -1)
    mkdir -p /tmp/x && cd /tmp/x && "$app" --appimage-extract >/dev/null 2>&1 || exit 1
    exe=
    for name in r4code t3code; do
      [ -x /tmp/x/squashfs-root/$name ] && exe=/tmp/x/squashfs-root/$name
    done
    [ -n "$exe" ] || { echo "no executable in squashfs-root" >&2; exit 1; }
    cd /tmp
    s=$(now_ns)
    xvfb-run -a node "/opt/wt/$side/scripts/smoke-desktop-app.ts" --executable "$exe" \
      --artifacts-dir /tmp/smoke-artifacts >&2 || exit 1
    e=$(now_ns)
  else
    archive=$(ls "$A/$side-mirror/v0.0.1/"*-linux-x64.tar.gz | head -1)
    mkdir -p /tmp/cli && tar -xzf "$archive" -C /tmp/cli || exit 1
    launcher=$(ls /tmp/cli/*/t3 | head -1)
    port=38417
    s=$(now_ns)
    T3CODE_PORT=$port T3CODE_NO_BROWSER=1 "$launcher" >/tmp/cli.log 2>&1 &
    pid=$!
    end=$(($(date +%s) + 60))
    up=1
    while [ "$(date +%s)" -lt "$end" ]; do
      if curl -fsS -o /dev/null "http://127.0.0.1:$port/" 2>/dev/null; then
        up=0
        break
      fi
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.05
    done
    e=$(now_ns)
    kill -TERM "$pid" 2>/dev/null
    i=0
    while kill -0 "$pid" 2>/dev/null && [ $i -lt 100 ]; do
      sleep 0.1
      i=$((i + 1))
    done
    kill -KILL "$pid" 2>/dev/null
    cat /tmp/cli.log >&2
    [ "$up" = 0 ] || exit 1
  fi
  echo $(((e - s) / 1000000))
  exit 0
fi

variant=${1:?usage: cold-start.sh <t3-desktop|r4-desktop|t3-cli|r4-cli> <runs>}
runs=${2:?usage: cold-start.sh <variant> <runs>}
case "$variant" in t3-desktop | r4-desktop | t3-cli | r4-cli) ;; *)
  echo "unknown variant $variant" >&2
  exit 2
  ;;
esac
: "${R4_WT:?}" "${T3_WT:?}" "${ART:?}"
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
r4=$(CDPATH='' cd -- "$R4_WT" && pwd -P)
case "$here" in "$r4"/*) ;; *)
  echo "cold-start.sh must run from inside R4_WT ($r4)" >&2
  exit 2
  ;;
esac
inner="/opt/wt/r4/${here#"$r4"/}/cold-start.sh"
dir=${COLD_DIR:-$ART/../cold-start}
mkdir -p "$dir"

times=
fails=0
i=1
while [ "$i" -le "$runs" ]; do
  sbx="$dir/$variant-$i"
  rm -rf "$sbx"
  if ms=$(sh "$here/sandbox.sh" "$sbx" -- sh "$inner" --inner "$variant" 2>"$dir/$variant-$i.log"); then
    echo "$variant,$i,$ms"
    times="$times $ms"
  else
    echo "$variant,$i,FAIL (see $dir/$variant-$i.log)"
    fails=$((fails + 1))
  fi
  rm -rf "$sbx"
  i=$((i + 1))
done

if [ -n "$times" ]; then
  # shellcheck disable=SC2086
  sorted=$(printf '%s\n' $times | sort -n)
  n=$(printf '%s\n' "$sorted" | wc -l)
  if [ $((n % 2)) -eq 1 ]; then
    median=$(printf '%s\n' "$sorted" | sed -n "$(((n + 1) / 2))p")
  else
    a=$(printf '%s\n' "$sorted" | sed -n "$((n / 2))p")
    b=$(printf '%s\n' "$sorted" | sed -n "$((n / 2 + 1))p")
    median=$(((a + b) / 2))
  fi
  max=$(printf '%s\n' "$sorted" | tail -1)
  echo "$variant,median,$median"
  echo "$variant,max,$max"
fi
[ "$fails" -eq 0 ]
