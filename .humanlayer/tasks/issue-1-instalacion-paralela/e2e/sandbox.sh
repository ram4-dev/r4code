#!/bin/sh
# sandbox.sh <sbx> -- <cmd...>
# Runs <cmd> in a bwrap sandbox whose /home/agents is <sbx>/home and whose /tmp is <sbx>/tmp, so
# nothing it installs or launches can reach the real ~/.t3, ~/.local/bin or the user's services.
#
# Inputs (env):
#   R4_WT   R4Code worktree, mounted read-only at /opt/wt/r4
#   T3_WT   T3 base worktree (a8860fa47), mounted read-only at /opt/wt/t3
#   ART     artifacts directory, mounted read-only at /opt/artifacts
#   E2E_SYSROOT  optional: extracted .deb sysroot with libraries the host lacks (libgtk-3 on a
#                headless host). Mounted at /opt/sysroot and added to LD_LIBRARY_PATH.
#   E2E_SANDBOX_ENV  optional: extra "NAME=value" words exported inside (space separated).
#
# /run/user is hidden and the network is private (loopback only), so nothing inside can reach the
# user's systemd bus (t3code.service), the live T3 server's port, or another sandbox's ports.
# The PID namespace (with its own /proc) ends with the sandbox, so an app the updater relaunches
# cannot outlive it.
set -eu

usage() {
  echo "usage: R4_WT=... T3_WT=... ART=... sandbox.sh <sbx> -- <cmd...>" >&2
  exit 2
}

[ $# -ge 3 ] || usage
sbx=$1
shift
[ "$1" = "--" ] || usage
shift

: "${R4_WT:?R4_WT is required}"
: "${T3_WT:?T3_WT is required}"
: "${ART:?ART is required}"
toolchain="${E2E_TOOLCHAIN:-/home/agents/.local/share/r4code-toolchain}"

mkdir -p "$sbx/home" "$sbx/tmp"
sbx=$(realpath "$sbx")
real_home=/home/agents
real_t3=$(realpath -m "$real_home/.t3")

# The fake home must never be (or resolve to) the real home or the real T3 home.
fake_home=$(realpath -m "$sbx/home")
fake_t3=$(realpath -m "$sbx/home/.t3")
if [ "$fake_t3" = "$real_t3" ] || [ "$fake_home" = "$real_home" ] || [ "$fake_home" = "/" ]; then
  echo "sandbox.sh: refusing to run: $sbx/home resolves to the real home ($fake_home)" >&2
  exit 3
fi
if [ -L "$sbx/home/.t3" ]; then
  echo "sandbox.sh: refusing to run: $sbx/home/.t3 is a symlink" >&2
  exit 3
fi

# Options are prepended to the command, so the extras come first here and land after --clearenv
# and the root bind (bwrap applies both in order).
for kv in ${E2E_SANDBOX_ENV:-}; do
  set -- --setenv "${kv%%=*}" "${kv#*=}" "$@"
done

if [ -n "${E2E_SYSROOT:-}" ]; then
  set -- --ro-bind "$E2E_SYSROOT" /opt/sysroot \
    --setenv LD_LIBRARY_PATH /opt/sysroot/usr/lib/x86_64-linux-gnu \
    "$@"
fi

set -- --dev-bind / / \
  --tmpfs /opt \
  --tmpfs /run/user \
  --unshare-net \
  --unshare-pid \
  --proc /proc \
  --bind "$sbx/home" /home/agents \
  --bind "$sbx/tmp" /tmp \
  --ro-bind "$R4_WT" /opt/wt/r4 \
  --ro-bind "$T3_WT" /opt/wt/t3 \
  --ro-bind "$toolchain" /opt/toolchain \
  --ro-bind "$ART" /opt/artifacts \
  --die-with-parent \
  --clearenv \
  --setenv HOME /home/agents \
  --setenv USER agents \
  --setenv PATH /home/agents/.local/bin:/opt/toolchain/node_modules/.bin:/usr/local/bin:/usr/bin:/bin \
  --setenv LANG C.UTF-8 \
  --setenv DISPLAY :99 \
  --setenv TMPDIR /tmp \
  "$@"

exec bwrap "$@"
