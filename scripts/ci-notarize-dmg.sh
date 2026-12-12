#!/bin/bash
set -euo pipefail
: "${APPLE_SIGNING_IDENTITY:?}" "${APPLE_API_KEY_PATH:?}" "${APPLE_API_KEY:?}" "${APPLE_API_ISSUER:?}"
version=$(node -p "require('./package.json').version")
proof_dir="src-tauri/target/mac-release/$version"
mkdir -p "$proof_dir"
case "$1" in
  aarch64-apple-darwin) arch=aarch64; cpu=arm64 ;;
  x86_64-apple-darwin) arch=x64; cpu=x86_64 ;;
  bundle)
    cd "$proof_dir"
    for a in aarch64 x64; do
      jq -e --arg head "$(git rev-parse HEAD)" '.commit == $head' "$a.json" >/dev/null
    done
    COPYFILE_DISABLE=1 tar -cf mac.tar {aarch64,x64}.json Aiter_"${version}"_{aarch64,x64}.dmg Aiter_{aarch64,x64}.app.tar.gz
    shasum -a 256 mac.tar
    exit 0 ;;
  *) exit 1 ;;
esac
bundle="src-tauri/target/$1/release/bundle"
name="Aiter_${version}_${arch}.dmg"
dmg="$bundle/dmg/$name"
stage=$(mktemp -d "${TMPDIR:-/tmp}/aiter-dmg.XXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir -p "$bundle/dmg"
app="$stage/Aiter.app"
ditto "$bundle/macos/Aiter.app" "$app"
binary=$(plutil -extract CFBundleExecutable raw "$app/Contents/Info.plist")
lipo "$app/Contents/MacOS/$binary" -verify_arch "$cpu"
codesign --verify --deep --strict --verbose=2 "$app"
xcrun stapler validate "$app"
spctl -a -t execute "$app"
app_hash=$(codesign -dvvv --arch "$cpu" "$app" 2>&1 | sed -n 's/^CDHash=//p')
[[ "$app_hash" =~ ^[0-9a-f]{40}$ ]] || { echo "Missing signed app digest" >&2; exit 1; }
ln -s /Applications "$stage/Applications"
hdiutil create -volname Aiter -srcfolder "$stage" -ov -format UDZO "$dmg"
codesign --force --timestamp --sign "$APPLE_SIGNING_IDENTITY" --identifier com.sliver.aiter.dmg "$dmg"
submission=$(xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" \
  --issuer "$APPLE_API_ISSUER" --wait --output-format json)
ticket=$(jq -er 'select(.status == "Accepted") | .id | select(type == "string" and length > 0)' <<< "$submission")
xcrun stapler staple "$dmg"
codesign --verify --strict --verbose=2 "$dmg"
xcrun stapler validate "$dmg"
spctl -a -t open --context context:primary-signature "$dmg"
sha=$(shasum -a 256 "$dmg" | awk '{print $1}')
archive="Aiter_${arch}.app.tar.gz"
archive_path="$bundle/macos/$archive"
tar -czf "$archive_path" -C "$stage" Aiter.app
mkdir "$stage/extracted"
tar -xzf "$archive_path" -C "$stage/extracted"
extracted="$stage/extracted/Aiter.app"
codesign --verify --deep --strict "$extracted"
xcrun stapler validate "$extracted"
extracted_hash=$(codesign -dvvv --arch "$cpu" "$extracted" 2>&1 | sed -n 's/^CDHash=//p')
[[ "$extracted_hash" == "$app_hash" ]] || { echo "Archived app digest differs" >&2; exit 1; }
archive_sha=$(shasum -a 256 "$archive_path" | awk '{print $1}')
cp "$dmg" "$archive_path" "$proof_dir/"
jq -n --arg arch "$arch" --arg tag "v$version" --arg commit "$(git rev-parse HEAD)" \
  --arg name "$name" --arg sha "$sha" --arg app "$app_hash" --arg ticket "$ticket" \
  --arg archive "$archive" --arg archiveSha "$archive_sha" \
  '{arch:$arch, tag:$tag, commit:$commit, name:$name, sha256:$sha, appCdHash:$app, notarizationId:$ticket, archive:$archive, archiveSha256:$archiveSha}' \
  > "$proof_dir/$arch.json"
