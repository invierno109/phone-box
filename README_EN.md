<div align="center">

# PhoneBox

**Open and experience mobile apps right on your PC — instant WebView mode, native mode for any APK**

中文版 [README.md](README.md) · License [MIT](LICENSE) · v1.0.0

<img src="assets/icon.svg" width="96" alt="PhoneBox logo">

</div>

---

## What is this?

PhoneBox is a **self-built desktop mobile-app runner**. Double-click an `.apk` and it draws a
phone inside the window, then picks the right way to run it:

- **WebView mode** (default, instant): runs web apps bundled in the APK — just one Electron runtime, no system image download.
- **Native mode** (optional): runs any native APK via the official Android Emulator, with full Dalvik/ART and system services.
- **iOS / HarmonyOS packages**: WebView pages inside `.ipa` / `.hap` can be previewed; native-only packages are clearly marked as unsupported.

## How it works

An APK is just a **zip archive**. Most apps built with web technologies (Capacitor / Cordova /
Hybrid) keep their entire UI inside `assets/public` or `assets/www` — a plain static website.

```
APK file
  └─ unzip ─→ assets/public/ (HTML / CSS / JS / JSON / images)
       └─ served by a local HTTP server (random port on 127.0.0.1)
            └─ rendered by Chromium (same engine as Android WebView)
                 └─ wrapped in an Android phone shell (status bar / notch / nav bar / side keys)
```

Because it renders with **the very same Chromium engine that Android WebView uses**, the layout,
animations, fonts and interactions match a real device — no preview distortion.

## Features

| Capability | Details |
|---|---|
| **APK manifest parsing** | Hand-written binary `AndroidManifest.xml` (AXML) parser — package name, version, permissions, icon, size, entry count |
| **Device shell** | Status bar with clock / signal / battery, notch, bottom nav bar, side volume & power keys |
| **8 device presets** | Pixel 7 · Galaxy S24 · Xiaomi 14 · OnePlus 12 · Foldable · 10.1" tablet · **Square watch** · **Round watch** (watch strap and round dial appearance) |
| **Landscape / portrait** | One-click rotation, the shell turns with it |
| **Fit-to-window scaling** | Scales the whole device proportionally so nothing gets cut off |
| **Drag & drop** | Drop an `.apk` straight onto the window |
| **Data management** | Clear the app's localStorage in one click, reload it, or export/import a data snapshot |
| **Screenshot & recording** | Save the current view as PNG; record a WebM clip (browser-native encoding, no extra dependency) |
| **Multi-APK tabs** | Open several apps at once, each with its own local server and data, switch by clicking a tab |
| **Custom devices** | Add devices with any resolution/density beyond the 6 presets; saved locally |
| **LAN casting** | Watch the emulator from a phone browser (MJPEG stream with an access token) |
| **Dark theme** | Carefully tuned dark palette with real depth |

## Quick start

### Option 1 — portable folder (recommended, nothing to install)

Copy the whole folder and double-click `启动模拟器.bat` (or `run.bat` on other platforms).
The Electron runtime ships inside.

### Option 2 — from source

```bash
git clone <repo-url> phone-box
cd phone-box
npm install
npm start
```

> On Windows, if the Electron binary fails to download during `npm install`, use a mirror:
> ```bash
> set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
> npm install
> ```
> or run `install-electron-runtime.bat` to fetch the runtime manually.

### Opening an APK

1. Click **"打开 APK 文件"** (Open APK) on the left and pick an `.apk`;
2. or drag an `.apk` into the window;
3. or pass a path on the command line: `npm start -- "D:/path/to/app.apk"`.

## Limitations (please read)

PhoneBox uses a **three-mode** architecture.

### Mode A: WebView preview (current default, working)

Parses `assets/public` from the APK, serves it over local HTTP, renders it with Chromium.

- ✅ Great for Capacitor / Cordova / WebView hybrid apps — UI is fully interactive
- ✅ Starts instantly, no system image download
- ❌ Does not execute native `.so` code inside the APK
- ❌ Not a complete Android system: no Dalvik/ART, no system services, no notifications

> **Pure-native apps won't run in WebView mode** — switch to Native mode (Mode B) instead.
> WebView mode shows "Web 资源：无（原生 APK）" so the reason is explicit.

### Mode B: Native mode (implemented ✅)

Runs **arbitrary native APKs** with a real Dalvik/ART, system services and notifications.

- Reuses the **official Google Android Emulator** (Apache-2.0) instead of reimplementing an Android runtime
- The system image (`android-34;google_apis;x86_64`) is installed locally, never redistributed via the repo
- Switch modes from the left panel; it shows the live readiness of virtualization, emulator,
  system image and AVD
- **Prerequisite: working CPU virtualization** — measured on this machine as
  `WHPX ... is installed and usable` (Windows Hypervisor Platform, **no BIOS change needed**);
  when unavailable it says so explicitly instead of failing silently
- **Sensors are explicitly out of scope** (gyroscope / accelerometer / GPS)
- Frames are streamed back with `adb screencap` (~2–3 fps)

Implementation notes and the pitfalls hit along the way:
[**Native Mode Technical Plan**](docs/native-mode-plan.md).

### Mode B2: Watch native mode (Wear OS, implemented ✅)

The native-mode panel switches between **Phone / Watch**. Watch mode uses the official
**Wear OS 5 (API 34)** image with a round AVD (384×384) and can install real watch APKs
(`android.hardware.type.watch`).

- The watch image is ~**4.2 GB**; download it once via "Download image"
- "Watch AVD" creates the virtual device; switching back to phone stops the watch emulator
- Phone and watch AVDs coexist; the right one is auto-detected per mode
- The watch screen sleeps by default — wake it with input if it looks black

### Mode C: iOS / HarmonyOS package preview (implemented ✅)

- Drop `.ipa` / `.hap` / `.hsp`: WebView pages inside the package (IPA `www`/`public`, HAP `resources/rawfile`) are previewed by the same local HTTP server
- Native-only iOS / HarmonyOS packages cannot run on Windows — the UI says so explicitly instead of pretending otherwise
- Native iOS execution uses a decoupled approach: it detects an externally installed runtime and **does not bundle the ~13.5 GB firmware**
- The iOS panel has a **one-click runtime installer** button (runs only when clicked, never on app startup); installation and firmware-guide text are shown in-app, with no external web links

All three modes coexist: **Mode A always stays available**; B/C depend on the local environment.

## Development

```
phone-box/
├─ src/
│  ├─ main.js        main process: window, local HTTP server, APK loading, IPC
│  ├─ apk.js         APK parsing: zip reader + binary AXML parser + icon extraction
│  ├─ preload.js     renderer bridge (contextIsolation enabled)
│  ├─ index.html     UI skeleton
│  ├─ style.css      theme & device shell styles
│  └─ renderer.js    device cards, APK info rendering, iframe mounting, drag & drop
├─ test/
│  ├─ apk.test.js    parser unit tests
│  ├─ e2e.js         end-to-end tests (CDP against the real window)
│  └─ shot.js        screenshot helper
├─ assets/icon.svg   brand icon
└─ 启动模拟器.bat
```

### Tests

```bash
npm test           # APK parser unit tests
npm run test:e2e   # end-to-end (start the app with the debug port enabled first: set PHONEBOX_DEBUG_PORT=9333)
```

## Roadmap

**Native mode** (see [Native Mode Technical Plan](docs/native-mode-plan.md))

- [x] P1 Virtualization detection + native-mode entry + explicit availability message
- [x] P2 Image download and AVD lifecycle management
- [x] P3 Screen streaming + APK install & launch (native apps verified running on Android 14)
- [x] P4 Notification forwarding, device presets aligned with native mode
- [x] P5 Image slimming (drop sensors), performance tuning, one-click image install/delete

**Other**

- [x] Multiple APKs in parallel tabs
- [x] App data import / export (localStorage snapshots)
- [x] Screen recording and screenshot export
- [x] More device presets (custom resolution and density)
- [x] LAN screen sharing (phone browser reaches the emulator on your PC)
- [x] Immersive mode (screen fills window; native view adapts to window ratio)
- [x] Game input forwarding (tap / swipe / keys → adb input)
- [x] Fully editable coordinate mapping (fit / zoom / offset / rotate / flip)
- [x] IPA / HAP WebView preview
- [x] Decoupled iOS runtime detection (external install, no bundled firmware)
- [x] Watch device form factors (square / round, strap and dial shell)
- [x] Watch native mode (Wear OS 5 image + round AVD, runs real watch APKs)

## FAQ

**Q: The APK opens to a blank screen.**
A: It is probably a pure-native app (no `assets/public` or `assets/www`). The panel will show
"Web 资源：无（原生 APK）", which means it can't be rendered in the current WebView mode.
Native mode — which is designed to handle exactly this — is documented in the
[technical plan](docs/native-mode-plan.md).

**Q: Can I run WeChat / Taobao?**
A: In Native mode, yes — such native APKs can be installed and launched (UI shows and basic interaction works). However, **sensors are out of scope** (gyroscope / accelerometer / GPS), so features relying on them or specific system services are limited; CPU virtualization is required.

**Q: Windows says "application control policy blocked this file".**
A: Some corporate security policies block unsigned executables. The source version runs the
official Electron runtime and is generally unaffected.

## License

[MIT](LICENSE) © 2026 PhoneBox Contributors
