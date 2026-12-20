#!/usr/bin/env bash
# Extracts the enriched-markdown fork's iOS and C++ sources into vendor/enrm for Package.swift, then
# fetches the tree-sitter runtime and grammars its syntax highlighting compiles, pinned by the fork's
# grammar-versions.json, and copies the shared link and file icons and the shared context-chip
# icons into vendor/icons for the link pills. The package is not a pnpm dependency here: it peers
# on react-native, which this app does not have.
set -euo pipefail
module="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(cd "$module/../../../.." && pwd)"
tarball="$repo/packages/mobile-native/deps/react-native-enriched-markdown-1.2.0-t3.20-f770272a.tgz"
destination="$module/vendor/enrm"
stamp="$destination/.tarball"
linkIcons="$repo/packages/mobile-native/assets/link-icons"
fileIcons="$repo/packages/mobile-native/assets/file-icons"
sharedIcons="$repo/packages/client-runtime/assets/context-chip-icons"
fingerprint="$(basename "$tarball") highlight math icons chips"
if [[ -f "$stamp" && -d "$module/vendor/icons/link-icons" && -d "$module/vendor/icons/file-icons" && -d "$module/vendor/icons/context-chip-icons" && "$(cat "$stamp")" == "$fingerprint" ]]; then
  exit 0
fi
rm -rf "$destination"
mkdir -p "$destination"
tar -xzf "$tarball" -C "$destination" --strip-components=1 \
  package/ios package/cpp package/LICENSE package/vendor-grammars.mjs package/vendor-ratex.mjs package/ratex-version.json
node "$destination/vendor-grammars.mjs" --from-npm \
  --vendor-dir "$destination/cpp/highlight/vendor" \
  --manifest "$destination/cpp/highlight/grammar-versions.json"
node "$destination/vendor-ratex.mjs" \
  --manifest "$destination/ratex-version.json" \
  --output "$destination/ios/vendor"
mkdir -p "$module/vendor/icons"
rm -rf "$module/vendor/icons/link-icons" "$module/vendor/icons/file-icons" "$module/vendor/icons/context-chip-icons"
cp -R "$linkIcons" "$fileIcons" "$sharedIcons" "$module/vendor/icons/"
echo "$fingerprint" > "$stamp"
