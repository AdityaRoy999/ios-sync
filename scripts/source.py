"""Create the public SideStore feed from the actual packaged app."""
import json
import os
import plistlib
from datetime import datetime, timezone
from pathlib import Path

info = plistlib.loads(Path("Payload/Luma.app/Info.plist").read_bytes())
version = info["CFBundleShortVersionString"]
assert version == "1.0." + os.environ["GITHUB_RUN_NUMBER"]
repo = os.environ["GITHUB_REPOSITORY"]
root = f"https://raw.githubusercontent.com/{repo}/main"
icon = root + "/phone/icon.png"
feed = Path("source.json")
history = json.loads(feed.read_text())["apps"][0]["versions"] if feed.exists() else []
release = dict(version=version, buildVersion=str(info["CFBundleVersion"]),
               date=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
               size=Path("Luma.ipa").stat().st_size,
               minOSVersion=info["MinimumOSVersion"],
               downloadURL=f"https://github.com/{repo}/releases/download/ios-{version}/Luma.ipa")
privacy = {key: value for key, value in info.items() if key.endswith("UsageDescription") and isinstance(value,str)}
app = dict(name="Luma", bundleIdentifier=info["CFBundleIdentifier"],
           developerName=repo.split("/")[0], iconURL=icon, tintColor="63DFC4",
           localizedDescription="Pair your iPhone with Luma for Windows to browse your library and transfer original photos and videos over local Wi-Fi.",
           versions=[release]+[x for x in history if x["version"]!=version][:19],
           appPermissions=dict(entitlements=[dict(name="com.apple.security.application-groups")],privacy=privacy),
           version=version, versionDate=release["date"], downloadURL=release["downloadURL"], size=release["size"])
source = dict(name="Luma",identifier="com.lumapair.source",sourceURL=root+"/source.json",
              iconURL=icon, tintColor="63DFC4", apps=[app],news=[])
feed.write_text(json.dumps(source,indent=2)+"\n")
