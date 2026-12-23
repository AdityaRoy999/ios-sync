#!/bin/bash
set -euo pipefail
device=$(xcrun simctl list devices available -j | python3 -c 'import json,sys;print(next(d["udid"] for k,ds in json.load(sys.stdin)["devices"].items() if "iOS" in k for d in ds if d["name"].startswith("iPhone")))')
xcrun simctl boot "$device" || true
app="$RUNNER_TEMP/ToolsSmoke.app"
mkdir -p "$app"
cat > "$app/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.luma.smoke</string>
<key>CFBundleName</key><string>ToolsSmoke</string>
<key>CFBundleExecutable</key><string>ToolsSmoke</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>UILaunchScreen</key><dict/>
<key>NSLocalNetworkUsageDescription</key><string>Test local pairing</string>
</dict></plist>
PLIST
xcrun --sdk iphonesimulator swiftc -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -target "$(uname -m)-apple-ios16.4-simulator" -swift-version 5 -parse-as-library scripts/ToolsSmoke.swift $(find phone/modules/luma/ios -name '*.swift' ! -name LumaModule.swift) -o "$app/ToolsSmoke"
codesign --force --sign - "$app"
xcrun simctl bootstatus "$device" -b
xcrun simctl install "$device" "$app"
xcrun simctl launch "$device" com.luma.smoke
file="$(xcrun simctl get_app_container "$device" com.luma.smoke data)/Documents/results.txt"
for i in {1..240}; do
 if test -f "$file" && grep -qE 'FAIL|PASS' "$file"; then break; fi
 sleep 1
done
cat "$file"
if ! grep -q PASS "$file"; then
  xcrun simctl spawn "$device" log show --last 6m --predicate 'process == "ToolsSmoke" AND (messageType == error OR messageType == fault)' | tail -30 || true
  exit 1
fi
