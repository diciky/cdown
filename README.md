<div align="center">

<img src="build/icon.png" width="120" alt="CDown" />

# CDown

**极速多线程下载器 · Windows / macOS / Linux**

[![Version](https://img.shields.io/badge/version-0.6.0-blue)](https://github.com/diciky/cdown/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)](#下载安装)
[![Electron](https://img.shields.io/badge/Electron-33-9feaf9)](https://www.electronjs.org/)

把每一次下载压榨到满速：多线程分段并行 · 断点续传 · 视频/流媒体/BT/大模型文件全支持

**开发者：[diciky](mailto:diciky.zl@gmail.com)** · [English](README.en.md)

</div>

---

## 🖼 界面

| 任务列表 | 设置 |
|---|---|
| ![任务列表](docs/screenshots/task-list.png) | ![设置](docs/screenshots/settings.png) |

| 抖音解析（多档清晰度） |
|---|
| ![抖音解析](docs/screenshots/douyin-modal.png) |

## ✨ 功能特性

| | 功能 | 说明 |
|---|---|---|
| ⚡ | **多线程分段下载** | HTTP Range 切段并行，最高 64 线程，慢段自动补线程 |
| ⏸ | **断点续传** | 暂停/中断/重启后从断点继续；分段失败自动重试（次数可在设置页配置，递增退避） |
| 🎬 | **视频站点下载** | 集成 yt-dlp：B站 / YouTube / X / TikTok 等 1800+ 站点，自动合并最高画质 |
| 📺 | **HLS 直播流** | m3u8 自动选最高码率，分片并发下载，ffmpeg 合并 MP4；**内置 AES-128 解密** |
| 🧲 | **BitTorrent** | aria2c 驱动，磁力链 / .torrent，支持 DHT、额外 tracker、限时做种 |
| 🤗 | **大模型文件** | HuggingFace 专项优化：预解析 CDN 直链，绕过分段签名限制 |
| 🎵 | **抖音无水印** | 内置解析（JS 挑战换 s_v_web_id），多档清晰度可选 |
| 🔍 | **网址嗅探** | 输入任意网址自动发现可下载文件：直链识别 / 页面标签与链接解析 / yt-dlp 全站画质清单 |
| 🚦 | **全局限速** | 一条配额约束所有任务，避免 64 线程把整条带宽打满 |
| 🌐 | **代理设置** | HTTP / SOCKS5，界面、探测、下载、HLS、yt-dlp、aria2 全链路生效 |
| 🍪 | **Cookie 导入** | Netscape cookies.txt，解锁 B站 1080P / 会员内容 / 登录后才下发地址的站点 |
| 📌 | **任务优先级** | 排队任务可一键置顶，急件先下 |
| 🌙 | **完成后关机** | 过夜守候下载，全部结束后提示并在 60 秒后关机 |
| ⏰ | **定时下载** | 设定开始/暂停时间（如 02:00 开始、07:00 暂停），到点自动执行，适合夜间带宽空闲时段 |
| 🆙 | **更新提醒** | 启动静默检查新版本，设置页可手动检查并前往下载 |
| 🌐 | **浏览器扩展** | Chrome/Edge 右键下载 + 全站媒体嗅探（后缀 + URL 关键词 + Content-Type 三重检测） |
| 📎 | **便捷操作** | 剪贴板自动识别链接、任务链接批量复制导出、来源站点徽章、日志复制 |

> 链接类型自动识别：`magnet:` / `.torrent` → BT ｜ `.m3u8` → HLS ｜ 视频站点域名 → yt-dlp ｜ 抖音 → 内置解析 ｜ 其余 → HTTP 多线程

## 📦 下载安装

前往 [**Releases**](https://github.com/diciky/cdown/releases) 页面下载：

| 文件 | 平台 | 说明 |
|---|---|---|
| `CDown.Setup.x.x.exe` | Windows 10/11 | 安装版（可选目录、创建快捷方式） |
| `CDown.x.x.exe` | Windows 10/11 | 便携版（免安装） |
| `CDown-x.x-arm64.dmg` / `.zip` | macOS (Apple Silicon) | 拖入 Applications |
| `CDown-x.x.AppImage` / `.deb` | Linux | 免安装 / Debian 系安装包 |
| `CDown-Extension-vx.x.zip` | 浏览器 | Chrome/Edge 扩展（解压后「加载已解压的扩展」） |
| `SHA256SUMS.txt` | 全部 | 安装包校验和，下载后可核对完整性 |

> **macOS 未签名说明**：当前发布包未使用 Developer ID 证书签名，首次打开需在 Finder 里右键 →「打开」，
> 或执行 `xattr -dr com.apple.quarantine /Applications/CDown.app`。签名/公证配置已接入 CI，
> 仓库配置 `MAC_CERT_P12`、`MAC_CERT_PASSWORD` 两个 secret 后即自动签名。

> **移动端说明**：CDown 基于 Electron（桌面框架），iOS/Android 无原生版本。安卓用户可通过支持扩展的
> 浏览器（Firefox for Android / Kiwi）安装 Release 里的扩展 zip，获得右键下载与媒体嗅探能力。

## 🎛 关键设置

设置入口：右上角 **⚙ 设置**。

- **全局限速**：填 KB/s，`0` 表示不限速。这是全局配额，不是单任务配额 —— 3 个任务同时跑也共享这一上限。
- **代理**：`http://127.0.0.1:7890` 或 `socks5://127.0.0.1:1080`，留空跟随系统代理。
  代理会作用于界面请求、网址嗅探、HTTP/HLS 下载、yt-dlp 与 aria2 全链路。
- **Cookie 文件**：用浏览器扩展（如「Get cookies.txt LOCALLY」）导出 Netscape 格式 cookies.txt，
  在设置里选中即可。适用于：B站 1080P/大会员、YouTube 会员、需要登录才下发播放地址的站点。
  选好后下方会显示「已加载 N 条 · 可用 N 条 · 过期 N 条 · 最近过期日期」，文件被移走或 cookie
  过期会直接提示 —— 登录态不生效时先看这一行。
- **失败重试次数**：单段失败后的自动重试次数（`0` = 失败即停，默认 8）。网络差时调大，流量敏感时调小。
- **定时下载**：填「开始」与「暂停」时间（24 小时制），到点自动恢复/暂停全部任务；留空不启用。
- **完成后自动关机**：勾选后，队列全部结束（含失败任务）时弹窗提示，60 秒后关机，可随时取消。
- **工具链状态**：显示 yt-dlp / ffmpeg / aria2c 是否就绪，缺失时可一键下载（yt-dlp 约 30MB、
  ffmpeg 约 45–80MB），落盘到用户数据目录而不是只读的应用包内。

## 🤖 自动构建（GitHub Actions）

推送 `v*` 标签即触发云端构建，**无需本地打包** —— 三平台（Windows / macOS / Linux）矩阵并行，
构建前会先跑核心引擎测试（`npm run test:core`），产物自动发布到 [Releases](https://github.com/diciky/cdown/releases)，
并附自动生成的**更新记录**（提交记录 + [`CHANGELOG.md`](CHANGELOG.md) 对应章节）与 `SHA256SUMS.txt`。

| 工作流 | 触发 | 行为 |
|---|---|---|
| Release / test | push main、tag | 无外网核心测试（Range/续传/HLS/AES-128/Cookie/限速） |
| Release / build | push main、tag | 三平台安装包，产物存 Actions Artifacts |
| Release / release | 仅 tag | 上传到 Releases + 校验和 |

## 🚀 从源码运行

```bash
git clone https://github.com/diciky/cdown.git
cd cdown
npm install
npm start
```

### 本地打包（可选，日常发版走 CI）

```bash
npm run dist               # Windows
npm run dist:mac           # macOS（有证书则签名）
npm run dist:mac:unsigned  # macOS 强制未签名
npm run dist:linux         # Linux
npm run dist:lite          # 精简包：不内嵌 bin/（装完约省 100MB，工具链在设置页按需下载）
```

### 测试

```bash
npm run test:core   # 核心引擎（无外网/无 GUI，CI 也跑这套）
npm test            # 全量（含抖音联网、界面截图、BT 端到端，本地跑）
npm run lint        # ESLint
```

> **前置准备**：`bin/yt-dlp`、`bin/ffmpeg` 不随仓库分发。CI 会自动下载；本地运行
> `npm start` 时也可在「设置 → 工具链」一键下载（落盘到用户数据目录，优先于 `bin/`）。

## 📁 数据目录

| 平台 | 路径 |
|---|---|
| macOS | `~/Library/Application Support/CDown` |
| Windows | `%APPDATA%\CDown` |
| Linux | `~/.config/CDown` |

内含 `config.json`（设置）、`tasks.json`（任务历史，默认保留 200 条）、`bin/`（按需下载的工具链）。
设置环境变量 `TDM_DATA_DIR` 可自定义（便于便携版与多实例）。

## 🗺 Roadmap

- 本地 API 增加 token 鉴权，并把 CORS 收窄到扩展来源（当前仅监听 `127.0.0.1`）
- Electron 升级到受支持的大版本（需回归 Windows/macOS/Linux 三端界面与生命周期）
- macOS 取得 Developer ID 后开启签名 + 公证，并切换到 electron-updater 全自动更新
- 默认发布精简包（当前为可选的 `npm run dist:lite`，需先验证按需下载在无网环境下的降级体验）

## 📄 License

[MIT](LICENSE) © [diciky](https://github.com/diciky)
