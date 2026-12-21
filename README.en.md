<div align="center">

<img src="build/icon.png" width="120" alt="CDown" />

# CDown

**A fast multi-threaded downloader · Windows / macOS / Linux**

[![Version](https://img.shields.io/badge/version-0.6.1-blue)](https://github.com/diciky/cdown/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](#install)
[![Electron](https://img.shields.io/badge/Electron-33-9feaf9)](https://www.electronjs.org/)

Squeeze every last bit out of your connection: parallel segmented downloads · resume support · video / HLS / BitTorrent / model files

**Author: [diciky](mailto:diciky.zl@gmail.com)** · [中文](README.md)

</div>

---

## 🖼 Screenshots

| Task list | Settings |
|---|---|
| ![Task list](docs/screenshots/task-list.png) | ![Settings](docs/screenshots/settings.png) |

| Douyin resolver (multiple quality tiers) |
|---|
| ![Douyin modal](docs/screenshots/douyin-modal.png) |

## ✨ Features

| | Feature | Details |
|---|---|---|
| ⚡ | **Segmented multi-threading** | HTTP Range splitting, up to 64 threads, slow segments automatically get extra workers |
| ⏸ | **Resume** | Continue after pause / crash / restart; failed segments retry with exponential backoff (retry count configurable) |
| 🎬 | **Video sites** | Powered by yt-dlp: Bilibili / YouTube / X / TikTok and 1800+ sites, best quality merged automatically |
| 📺 | **HLS streams** | Picks the highest bitrate variant, concurrent segment download, ffmpeg muxing; **built-in AES-128 decryption** |
| 🧲 | **BitTorrent** | Driven by aria2c, magnet links and .torrent files, DHT, extra trackers, optional seeding |
| 🤗 | **Model files** | HuggingFace-aware: resolves the CDN URL once so segmented requests skip per-segment signing |
| 🎵 | **Douyin without watermark** | Built-in resolver (JS challenge → s_v_web_id), choose from multiple quality tiers |
| 🔍 | **Link sniffing** | Paste any URL and CDown finds downloadable media: direct links, page tags/links, yt-dlp format list |
| 🚦 | **Global speed limit** | One shared quota for all tasks, so 64 threads can't saturate your entire line |
| 🌐 | **Proxy** | HTTP / SOCKS5 for the UI, probing, downloads, HLS, yt-dlp and aria2 |
| 🍪 | **Cookie import** | Netscape cookies.txt to unlock Bilibili 1080p, members-only content, login-gated URLs |
| 📌 | **Priorities** | Pin a queued task to the front |
| 🌙 | **Shutdown when done** | Overnight queue: prompt and power off 60 seconds after everything finishes |
| ⏰ | **Scheduled downloads** | Set a start time and a pause time (e.g. 02:00 → 07:00) and the queue follows it automatically |
| 🆙 | **Update check** | Silent check on startup, manual check in Settings with a link to Releases |
| 🌐 | **Browser extension** | Chrome/Edge right-click download + media sniffing (extension, URL keywords, Content-Type) |
| 📎 | **Quality of life** | Clipboard link detection, bulk link export, source badges, copyable logs |

> Link type detection: `magnet:` / `.torrent` → BT ｜ `.m3u8` → HLS ｜ video site domain → yt-dlp ｜ Douyin → built-in resolver ｜ everything else → multi-threaded HTTP

## 📦 Install

Download from [**Releases**](https://github.com/diciky/cdown/releases):

| File | Platform | Notes |
|---|---|---|
| `CDown.Setup.x.x.exe` | Windows 10/11 | Installer (custom directory, shortcuts) |
| `CDown.x.x.exe` | Windows 10/11 | Portable |
| `CDown-x.x-arm64.dmg` / `.zip` | macOS (Apple Silicon) | Drag into Applications |
| `CDown-x.x.AppImage` / `.deb` | Linux | Portable / Debian package |
| `CDown-Extension-vx.x.zip` | Browser | Chrome/Edge extension (unzip, then "Load unpacked") |
| `SHA256SUMS.txt` | All | Checksums to verify downloads |

> **macOS is unsigned for now**: right-click → Open the first time, or run
> `xattr -dr com.apple.quarantine /Applications/CDown.app`. Signing/notarization is already wired into CI:
> adding the `MAC_CERT_P12` and `MAC_CERT_PASSWORD` secrets enables it automatically.

> **Mobile**: CDown is an Electron desktop app; there is no native iOS/Android build. Android users can install
> the extension zip from Releases in a browser that supports extensions (Firefox for Android / Kiwi).

## 🎛 Key settings

Open **⚙ Settings** in the top-right corner.

- **Global speed limit**: KB/s, `0` means unlimited. It is a global quota — three concurrent tasks share it.
- **Proxy**: `http://127.0.0.1:7890` or `socks5://127.0.0.1:1080`; empty follows the system proxy.
- **Cookie file**: export a Netscape cookies.txt (e.g. with "Get cookies.txt LOCALLY") and select it here.
  The line below shows how many cookies loaded, how many are valid, how many expired and the nearest expiry —
  if a login-gated site still fails, check that line first.
- **Retry count**: automatic retries per failed segment (`0` = stop immediately, default 8).
- **Scheduled downloads**: start time / pause time (24h); empty disables it. The queue resumes or pauses on schedule.
- **Shutdown when done**: prompt + 60-second countdown once the queue is empty, cancelable.
- **Toolchain**: shows whether yt-dlp / ffmpeg / aria2c are ready and can download yt-dlp (~30MB) or
  ffmpeg (~45–80MB) on demand into the user data directory instead of the read-only app bundle.

## 🤖 CI builds (GitHub Actions)

Pushing a `v*` tag builds everything in the cloud — no local packaging needed. Windows / macOS / Linux run in
parallel, core engine tests (`npm run test:core`) run first, and artifacts are published to
[Releases](https://github.com/diciky/cdown/releases) together with generated release notes and `SHA256SUMS.txt`.

## 🚀 Run from source

```bash
git clone https://github.com/diciky/cdown.git
cd cdown
npm install
npm start
```

### Packaging (optional — releases go through CI)

```bash
npm run dist               # Windows
npm run dist:mac           # macOS (signed when a certificate is available)
npm run dist:mac:unsigned  # macOS, force unsigned
npm run dist:linux         # Linux
npm run dist:lite          # Lite build: no bundled bin/ (~100MB smaller, toolchain downloaded on demand)
```

### Tests

```bash
npm run test:core   # core engine (no network / no GUI, also used by CI)
npm test            # everything (network, UI screenshots, BT end-to-end)
npm run lint        # ESLint
```

> **Prerequisite**: `bin/yt-dlp` and `bin/ffmpeg` are not committed. CI downloads them; when running from source
> you can also use "Settings → Toolchain" to download them on demand (stored in the user data directory and
> preferred over `bin/`).

## 📁 Data directory

| Platform | Path |
|---|---|
| macOS | `~/Library/Application Support/CDown` |
| Windows | `%APPDATA%\CDown` |
| Linux | `~/.config/CDown` |

Contains `config.json`, `tasks.json` (history, 200 entries by default) and `bin/` (on-demand toolchain).
Set `TDM_DATA_DIR` to override it (portable installs, multiple instances).

## 🗺 Roadmap

- Token auth for the local API and narrower CORS (currently bound to `127.0.0.1`)
- Upgrade Electron to a supported major (needs UI/lifecycle regression on all three platforms)
- Sign + notarize with a Developer ID and switch to fully automatic updates via electron-updater
- Ship the lite build by default (currently opt-in via `npm run dist:lite`)

## 📄 License

[MIT](LICENSE) © [diciky](https://github.com/diciky)
