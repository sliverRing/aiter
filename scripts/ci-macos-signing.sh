#!/bin/bash
set -euo pipefail
umask 077
: "${APPLE_CERTIFICATE:?}" "${APPLE_CERTIFICATE_PASSWORD?}" "${APPLE_SIGNING_IDENTITY:?}"
: "${APPLE_API_KEY:?}" "${APPLE_API_KEY_P8:?}" "${APPLE_API_ISSUER:?}"

# Both Tauri and the subsequent DMG signing step use this runner-owned keychain.
keychain="$RUNNER_TEMP/aiter-signing.keychain-db"
certificate="$RUNNER_TEMP/aiter-developer-id.p12"
keyfile="$RUNNER_TEMP/AuthKey_${APPLE_API_KEY}.p8"
password=$(openssl rand -hex 32)
printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$certificate"
trap 'rm -f "$certificate"' EXIT
printf '%s\n' "$APPLE_API_KEY_P8" > "$keyfile"
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$certificate" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" > /dev/null
keychains=("$keychain")
while IFS= read -r existing; do
  keychains+=("$existing")
done < <(security list-keychains -d user | sed -E 's/^[[:space:]]*"//; s/"$//')
security list-keychains -d user -s "${keychains[@]}"
security find-identity -v -p codesigning "$keychain" | grep -F -- "$APPLE_SIGNING_IDENTITY" > /dev/null
{
  echo "APPLE_SIGNING_IDENTITY=$APPLE_SIGNING_IDENTITY"
  echo "APPLE_API_KEY_PATH=$keyfile"
  echo "APPLE_API_KEY=$APPLE_API_KEY"
  echo "APPLE_API_ISSUER=$APPLE_API_ISSUER"
} >> "$GITHUB_ENV"
