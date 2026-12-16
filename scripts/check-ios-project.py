#!/usr/bin/env python3
"""Checks the integrity of the iOS project file without Xcode.

Swift source files are added to the Xcode project by hand, so this script confirms that the
references in the project file are consistent: every Swift source file has a file reference,
appears in a group and is in the compile sources phase; Info.plist parses and contains the
configuration needed for the WhatsApp integration and file associations; the SwiftUI entry point
hosts the view controller that registers the app's plugin and passes opened files on to it.
"""

import json
import plistlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "native" / "ios" / "App"
failures: list[str] = []


def check(condition: bool, message: str) -> None:
    print(("ok    " if condition else "FAIL  ") + message)
    if not condition:
        failures.append(message)


project = (APP / "App.xcodeproj" / "project.pbxproj").read_text()
check(project.count("{") == project.count("}") and project.count("(") == project.count(")"), "project.pbxproj has balanced braces and parentheses")

file_refs = dict(re.findall(r"^\t\t(\w{24}) /\* (.+?) \*/ = \{isa = PBXFileReference;", project, re.M))
build_files = re.findall(r"^\t\t(\w{24}) /\* (.+?) in (\w+) \*/ = \{isa = PBXBuildFile; fileRef = (\w{24})", project, re.M)
identifiers = [identifier for identifier, _ in re.findall(r"^\t\t(\w{24}) /\* (.+?) \*/ = \{", project, re.M)]
check(len(identifiers) == len(set(identifiers)), "object identifiers are unique")

# The Xcode project can't read package.json, so scripts/sync-version.mjs copies the version into it.
package_version = json.loads((ROOT / "package.json").read_text())["version"].split("-")[0]
marketing_versions = set(re.findall(r"MARKETING_VERSION = ([^;]+);", project))
check(marketing_versions == {package_version}, f"the Xcode project version matches package.json {package_version} (run node scripts/sync-version.mjs)")
# Localized resources (the launch screen storyboard) are variant groups in the project, not plain file references.
variant_groups = set(re.findall(r"^\t\t(\w{24}) /\* .+? \*/ = \{\s*isa = PBXVariantGroup;", project, re.M))
check(all(ref in file_refs or ref in variant_groups for _, _, _, ref in build_files), "every build file points to an existing file reference or variant group")

sources_match = re.search(r"isa = PBXSourcesBuildPhase;.*?files = \((.*?)\);", project, re.S)
check(sources_match is not None, "project.pbxproj has a sources build phase")
sources_phase = sources_match.group(1) if sources_match else ""
swift_files = sorted(path.name for path in (APP / "App").glob("*.swift"))
for name in swift_files:
    refs = [identifier for identifier, file_name in file_refs.items() if file_name == name]
    builds = [identifier for identifier, file_name, phase, _ in build_files if file_name == name and phase == "Sources"]
    in_group = bool(refs) and re.search(rf"children = \([^)]*{refs[0]} /\* {re.escape(name)} \*/", project, re.S) is not None
    in_sources = bool(builds) and builds[0] in sources_phase
    check(len(refs) == 1 and len(builds) == 1 and in_group and in_sources, f"{name} is referenced, grouped and compiled")

with (APP / "App" / "Info.plist").open("rb") as handle:
    info = plistlib.load(handle)

check("whatsapp" in info.get("LSApplicationQueriesSchemes", []), "Info.plist allows querying the whatsapp URL scheme")
# The web view reports the language iOS picks among the app's declared localizations, not the system language itself: without
# Chinese declared here, a Chinese system would get English on first launch (src/i18n.ts follows navigator.language).
check({"en", "zh-Hans"} <= set(info.get("CFBundleLocalizations", [])), "Info.plist declares the English and Chinese localizations of the UI")
check(bool(info.get("NSCameraUsageDescription")) and bool(info.get("NSPhotoLibraryUsageDescription")), "Info.plist has camera and photo library usage descriptions")
exported = {item["UTTypeIdentifier"]: item for item in info.get("UTExportedTypeDeclarations", [])}
handled = [identifier for document in info.get("CFBundleDocumentTypes", []) for identifier in document["LSItemContentTypes"]]
check(all(identifier in exported for identifier in handled) and bool(handled), "every handled document type is declared")
check(any("wastickers" in item["UTTypeTagSpecification"]["public.filename-extension"] for item in exported.values()), "the .wastickers extension is registered")

# Since Capacitor 9 the app starts from a SwiftUI App struct (App.swift) that owns the window; there is no main storyboard.
sources = {name: (APP / "App" / name).read_text() for name in swift_files}
check(sum(len(re.findall(r"^@main\b", text, re.M)) for text in sources.values()) == 1 and "@main" in sources.get("App.swift", ""), "App.swift holds the only @main entry point")
check("UIMainStoryboardFile" not in info and "UISceneConfigurations" not in info.get("UIApplicationSceneManifest", {}), "Info.plist leaves the window to the SwiftUI App struct (no main storyboard or scene configuration)")
check("class MainViewController: CAPBridgeViewController" in sources.get("MainViewController.swift", "") and "MainViewController()" in sources.get("CapacitorView.swift", ""), "CapacitorView hosts MainViewController, which registers the plugin")
# A scene delegate that implements scene(_:openURLContexts:) would take the URL away from .onOpenURL, and StickerBridgePlugin
# receives files opened with the app through the notification that SceneDelegateProxy posts.
check(".onOpenURL" in sources.get("App.swift", "") and "SceneDelegateProxy.shared.handle(openURL:" in sources.get("App.swift", "") and re.search(r"func scene\([^)]*openURLContexts", sources.get("SceneDelegate.swift", "")) is None, "files opened with the app reach Capacitor through App.swift")

plugin = (APP / "App" / "StickerBridgePlugin.swift").read_text()
declared = set(re.findall(r'CAPPluginMethod\(name: "(\w+)"', plugin))
implemented = set(re.findall(r"@objc func (\w+)\(_ call: CAPPluginCall\)", plugin))
web = (ROOT / "src" / "lib" / "native.ts").read_text()
interface_parts = web.split("export interface StickerBridgePlugin {")
check(len(interface_parts) == 2, "native.ts declares the StickerBridgePlugin interface")
interface_body = interface_parts[1].split("\n}")[0] if len(interface_parts) == 2 else ""
interface = set(re.findall(r"^  (\w+)\(", interface_body, re.M)) - {"addListener"}
check(declared == implemented, "every declared plugin method is implemented in Swift")
check(declared == interface, "the Swift plugin implements exactly the methods of the TypeScript interface")

sys.exit(1 if failures else 0)
