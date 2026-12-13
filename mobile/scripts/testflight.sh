#!/usr/bin/env bash
#
# Archives the iOS app for the real site and uploads it to TestFlight:
#
#   pnpm mobile:testflight               upload with the next build number
#   pnpm mobile:testflight --build 12    upload with this build number
#   pnpm mobile:testflight --no-upload   only archive; changes nothing at Apple
#
# Needs an Apple account for the team in Xcode (Settings > Accounts) and the
# app's record in App Store Connect.
set -euo pipefail
cd "$(dirname "$0")/../.."

app=mobile/ios/App
project=$app/App.xcodeproj
pbxproj=$project/project.pbxproj
out=$app/build/testflight

upload=true
build=
while [ $# -gt 0 ]; do
  case "$1" in
    --no-upload) upload=false ;;
    --build) build=${2:-}; [[ $build =~ ^[1-9][0-9]*$ ]] || { echo "--build needs a whole number" >&2; exit 2; }; shift ;;
    --) ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

# The first value of a build setting in the Xcode project.
setting() { sed -nE "s/^[[:space:]]*$1 = ([^;]+);/\1/p" "$pbxproj" | head -1; }

[ -n "$build" ] || build=$(($(setting CURRENT_PROJECT_VERSION) + 1))
version=$(setting MARKETING_VERSION)
# Never .env's URL, which is usually the dev server: the real domain from
# WKAppBoundDomains (which also lists localhost, where the bundled page runs).
domain=$(plutil -extract WKAppBoundDomains json -o - "$app/App/Info.plist" |
  node -e 'const d = JSON.parse(require("node:fs").readFileSync(0, "utf8")).find((h) => h !== "localhost"); if (!d) process.exit(1); process.stdout.write(d)') ||
  { echo "No server domain in WKAppBoundDomains (Info.plist)" >&2; exit 1; }
url=https://$domain

echo "==> Chatter $version ($build) for $url"
# Afterward, point the Xcode project back at .env's URL for local runs.
trap 'pnpm mobile:sync >/dev/null 2>&1 || echo "Run pnpm mobile:sync before your next local build." >&2' EXIT
CHATTER_CAPACITOR_URL=$url IOS_BUNDLE_ID=$(setting PRODUCT_BUNDLE_IDENTIFIER) pnpm mobile:sync

rm -rf "$out"
mkdir -p "$out"
archive=(xcodebuild archive -quiet -project "$project" -scheme App -configuration Release
  -destination 'generic/platform=iOS' -archivePath "$out/App.xcarchive"
  CURRENT_PROJECT_VERSION="$build")
if ! $upload; then
  "${archive[@]}"
  echo "==> Archived, not uploaded: $out/App.xcarchive"
  exit
fi
"${archive[@]}" -allowProvisioningUpdates

cat > "$out/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key>
	<string>app-store-connect</string>
	<key>destination</key>
	<string>upload</string>
	<key>teamID</key>
	<string>$(setting DEVELOPMENT_TEAM)</string>
	<key>manageAppVersionAndBuildNumber</key>
	<false/>
</dict>
</plist>
PLIST
xcodebuild -exportArchive -archivePath "$out/App.xcarchive" -exportPath "$out/export" \
  -exportOptionsPlist "$out/ExportOptions.plist" -allowProvisioningUpdates

# Saved only now, so a failed run doesn't use up a build number.
sed -i '' -E "s/(CURRENT_PROJECT_VERSION = )[^;]+;/\1$build;/" "$pbxproj"
echo "==> Uploaded $version ($build). Commit $pbxproj to keep the build number."
echo "    Once processed, it's at https://appstoreconnect.apple.com under TestFlight."
