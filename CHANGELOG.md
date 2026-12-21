# 更新日志（Changelog）

所有显著变更记录于此文件。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本遵循语义化版本。

## [0.6.1] - 2026-12-22

### 修复
- **随包 aria2c 在 macOS 上无法启动**：只打包了 libcrypto/libssl，漏掉 OpenSSL provider 模块，
  aria2c 启动即以 `OSSL_PROVIDER_load 'legacy' failed` 退出，表现为「BT 任务一添加就失败且没有任何进度」。
  打包脚本现在一并收集 `lib/ossl-modules`、改写为相对引用并重签，启动时用 `OPENSSL_MODULES` 指回包内目录
- **工具链探测把目录当成可执行文件**：`bin/aria2` 这种目录布局会命中候选列表，
  设置页显示「aria2c 就绪」但实际跑不起来；现在要求候选必须是文件
- **BT 测试脚本硬编码 `/opt/homebrew/bin/aria2c`**：没装 homebrew aria2 的环境必然 ENOENT，
  看起来像 BT 功能坏了；改为「环境变量 → 应用自身探测（含随包 bin/aria2）→ homebrew」
- **打包端到端测试的应用路径**是另一台机器上的绝对路径，换工作区就报「找不到可执行文件」；改为仓库内 `dist/`

### 工程
- `npm test` 纳入 0.6.0 套件（定时下载 / 重试次数 / Cookie 状态 / 工具链源）
- aria2 相关脚本统一通过 `bt-testkit` 解析可执行文件路径与启动环境，避免各脚本各自硬编码

## [0.6.0] - 2026-12-22

### 新增
- **定时下载**：设置开始 / 暂停时间（24 小时制），到点自动恢复或暂停全部任务；
  主进程 20 秒轮询 + 按分钟去重，系统休眠唤醒后也能命中，界面会 toast 提示本次触发
- **失败重试次数可配置**：单段重试次数由设置页配置（0 = 失败即停，默认 8），替代原先写死的 8 次
- **Cookie 状态提示**：设置页显示已加载 / 可用 / 已过期条数与最近过期日期；
  文件被移动删除、格式不对、cookie 过期都会直接说明，不用再靠猜
- **ffmpeg 按需下载**：基于 ffmpeg-static 的单文件资产（darwin arm64/x64、linux arm64/x64、win32 x64），
  下载路径与 yt-dlp 一致，无需系统解压工具
- **精简包构建**：`npm run dist:lite` 不内嵌 `bin/`（约省 100MB），工具链全部按需下载
- **扩展与内核版本握手**：扩展弹窗读取内核 `/status.version` 与自身 manifest 比对，
  版本不一致时明确提示该升级哪一侧（避免「参数不被识别」的静默失败）
- **英文 README**（[README.en.md](README.en.md)）与界面截图（`docs/screenshots/`）

### 修复
- 未配置 Cookie 文件时不再把空路径当成「文件缺失」反复提示

## [0.5.0] - 2026-12-21

### 新增
- **全局限速**：令牌桶实现，所有任务共享一条配额；HTTP / HLS / yt-dlp / aria2 均接入
- **代理设置**：HTTP / SOCKS5，作用于 Chromium session（界面、嗅探、下载、HLS）以及 yt-dlp、aria2
- **Cookie 导入**：支持 Netscape cookies.txt，按域名/路径/secure/过期时间匹配，
  用于 B站 1080P、会员内容、登录后才下发播放地址的站点；HTTP/HLS/嗅探/yt-dlp 全链路生效
- **HLS AES-128 内置解密**：自己拉取密钥并按媒体序号推导 IV，不再依赖 yt-dlp；
  同时支持 `EXT-X-MAP` 初始化分片（fMP4）。SAMPLE-AES / AES-CTR 仍委派 yt-dlp
- **任务优先级**：排队任务可置顶/取消置顶，派发按「优先级 + 创建时间」排序
- **完成后自动关机**：队列全部结束后弹窗提示，60 秒倒计时关机，可取消
- **更新提醒**：启动静默检查 GitHub Releases，设置页可手动检查并前往下载；
  说明：macOS 未签名版本不支持 electron-updater 的静默安装，因此采用「提示 + 打开下载页」
- **工具链管理**：设置页显示 yt-dlp / ffmpeg / aria2c 状态，缺失时可一键下载 yt-dlp 到用户数据目录
- **任务历史上限**：默认保留 200 条，超出后丢弃最旧的已结束记录，避免 tasks.json 无限膨胀

### 工程
- CI 增加核心测试门禁（`npm run test:core`：Range/续传/HLS 失败/AES-128/Cookie/限速），构建前先跑测试
- Release 上传 `SHA256SUMS.txt`；扩展 manifest 版本随 package.json 同步
- macOS 签名条件化：配置 `MAC_CERT_P12` / `MAC_CERT_PASSWORD` 后自动签名，否则显式走未签名
- 新增 ESLint（扁平配置）、Prettier、EditorConfig、Dependabot
- 引擎统一通过 `setFetcher` 注入 Chromium 网络栈：代理与 TLS 指纹行为在 HTTP/HLS/嗅探之间保持一致

## [0.4.5] - 2026-10-25

### 新增
- HLS 下载改走 Chromium 网络栈（`session.fetch`），修复按 TLS 指纹拦截非浏览器客户端的站点（ECONNRESET）
- 入队前网址预检（`probe:url`）：判定为网页时自动转「嗅探」，不再把详情页存成 `.bin`
- 嗅探增强：不再枚举属性名，任意引号包裹的媒体扩展名均纳入；`index.m3u8` 补父目录去重名；
  识别「金币/VIP/登录解锁」页面并直接说明原因

### 修复
- m3u8 失败原因可读化：提取 undici `fetch failed` 的 cause 错误码；403/404/5xx 回显站点响应体原文
- 下载阶段识别 `text/html` 响应并抛 `EPAGEHTML`，避免重试无意义的网页请求

## [0.4.1] - 2026-09-29

### 修复
- 抖音：支持 `modal_id` 形式的分享链接；修复 DASH 条目无声与清晰度档位重复

## [0.4.0] - 2026-09-28

### 新增
- 抖音视频下载：内置解析（隐藏窗口跑 JS 挑战换签名），无水印、多档清晰度可选

## [0.3.0] - 2026-09-28

### 新增
- BitTorrent 下载（aria2c 驱动）：磁力链 / .torrent、DHT、额外 tracker、限时做种

### 修复
- 打开所在文件夹在路径不存在时静默失败（改为三级降级并给出提示）
- 文件命名：按字节截断，修复中文长文件名 `ENAMETOOLONG`

## [0.2.3] - 2026-09-26

### 新增
- **网址嗅探功能**（主程序）：新增「🔍 嗅探」按钮，输入任意网址即可发现页面中的可下载文件
  - 直链文件：输入 m3u8/mp4/zip/pdf 等直链直接识别
  - 普通网页：解析 `<video>/<audio>/<source>/og:video` 标签 + 全文扫描媒体/文件链接（含内嵌 JS、相对路径自动补全、GBK/UTF-8 自适应）
  - 视频站点：yt-dlp 全站解析（1800+ 站点），可勾选指定画质/音质下载，或选「最佳画质自动合并」
  - 嗅探结果支持全选/多选、线程数设置、批量下载
- **浏览器扩展嗅探全站增强**：
  - 新增响应 `Content-Type` 检测（video/*、audio/*、m3u8 清单、DASH、MPEG-TS），不再仅依赖文件后缀
  - URL 关键词匹配增强（m3u8/mpd/manifest 任意位置命中）
  - 弹窗新增「▶ 本页视频」：当前页面网址直接发给 CDown 走 yt-dlp 解析
  - 每标签页捕获上限提升至 300 条

### 修复
- 来源站点映射表重复的 Twitch 条目

## [0.2.2] - 2026-09-26

### 修复
- yt-dlp 视频任务暂停后进程未真正终止（PyInstaller onefile 父子进程结构）——改用 `taskkill /T /F` 杀整棵进程树，Linux/macOS 使用 SIGTERM
- 视频标题乱码：强制 `--encoding utf-8` + `PYTHONUTF8=1`，并用 `--print-to-file after_move:filepath` 从文件系统读回真实最终文件名（历史乱码任务在下载完成时自动自愈）

### 新增
- 所有任务显示并行线程/并发分片数
- 重新下载功能（↻，视频任务自动重新探测正确标题）
- 任务链接批量复制 / 导出为文件；来源站点徽章（20+ 站点识别）
- 设置页新增「关于」信息与剪贴板监听开关

## [0.2.1] - 2026-09-26

### 修复
- yt-dlp 暂停失效（taskkill 进程树方案）
- 中文标题 GBK 乱码（PYTHONUTF8 强制）

### 新增
- 线程数显示（视频任务为并发分片数）
- 重新下载时视频任务自动重探测标题

## [0.2.0] - 2026-09-26

### 新增
- 品牌更名为 CDown，全新应用图标（AI 生成，多尺寸 ICO）
- HuggingFace 大文件下载优化（302 预解析 CDN 直链 + X-Linked-Size）
- 启动时孤儿临时文件自动清扫
- 暂停/恢复改用 worker 复用方案（保留内存分段状态）
- 界面任务详情面板：分段进度网格 + 运行日志 + 复制日志

### 修复
- 任务重复派发竞态（探测期间任务仍为 pending 导致双下载器写同一文件）
- 推送节流丢失终态事件（改为前沿+尾沿节流，暂停状态必达界面）

## [0.1.0] - 2026-09-26

### 首个版本
- 64 线程分段并行下载引擎（HTTP Range），断点续传，任务队列持久化
- yt-dlp 集成（B站/YouTube/X/TikTok 等 1800+ 站点）
- m3u8/HLS 分片流下载与 ffmpeg 合并
- Chrome/Edge 浏览器扩展（右键下载 + 页面媒体嗅探 + 本地 API 通信）
- Electron 桌面界面：任务卡片、实时速度、详情日志面板
