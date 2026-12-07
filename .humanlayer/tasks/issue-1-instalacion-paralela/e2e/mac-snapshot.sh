#!/bin/sh
# mac-snapshot.sh <dir>
# Read-only snapshot of the T3 / R4Code footprint on a Mac (05 §6, step 0 and S1–S4).
# Writes t3.names, t3.keys.sha, appsupport.names, launchagents.sha, launchctl.txt,
# processes.txt, which.txt and, if ~/.r4code exists, r4code.names. Never writes outside <dir>.
set -u
out=${1:?usage: mac-snapshot.sh <dir>}
mkdir -p "$out"

if [ -d "$HOME/.t3" ]; then
  find "$HOME/.t3" -maxdepth 2 -not -path '*/worktrees/*' | sort >"$out/t3.names"
else
  : >"$out/t3.names"
fi

: >"$out/t3.keys.sha"
for f in "$HOME/.t3/userdata/settings.json" "$HOME/.t3/bin/t3" "$HOME/.local/bin/t3"; do
  [ -e "$f" ] || continue
  shasum -a 256 "$f" >>"$out/t3.keys.sha"
  if [ -L "$f" ]; then
    target=$(readlink "$f")
    case "$target" in /*) ;; *) target="$(dirname "$f")/$target" ;; esac
    [ -e "$target" ] && shasum -a 256 "$target" >>"$out/t3.keys.sha"
  fi
done

ls -1A "$HOME/Library/Application Support" 2>/dev/null | sort >"$out/appsupport.names"
(cd "$HOME/Library/LaunchAgents" 2>/dev/null && shasum -a 256 * 2>/dev/null) | sort >"$out/launchagents.sha"
launchctl list 2>/dev/null | grep -E 't3tools|ram4dev' >"$out/launchctl.txt"
pgrep -fl 'T3 Code|R4Code' >"$out/processes.txt"
{
  command -v t3 || echo "t3: not found"
  command -v r4code || echo "r4code: not found"
} >"$out/which.txt"
if [ -d "$HOME/.r4code" ]; then
  find "$HOME/.r4code" -maxdepth 2 | sort >"$out/r4code.names"
fi
echo "snapshot written to $out"
