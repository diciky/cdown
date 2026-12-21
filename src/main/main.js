// CDown - Electron 主进程
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, nativeImage, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const IS_MAC = process.platform === 'darwin';

// 应用名：决定 macOS 菜单栏名称与 userData 目录名，必须在任何 getPath 之前设置，
// 否则开发模式下菜单栏显示 "Electron"、数据会落到 Application Support/Electron。
app.setName('CDown');

// 仅按需关闭硬件加速（远程桌面 / 虚拟机等无 GPU 环境）。
// 原来是无条件调用，会让 macOS 上界面掉帧、滚动发虚、动画卡顿。
if (process.env.CDOWN_DISABLE_GPU === '1') app.disableHardwareAcceleration();

// 打包后数据目录放到用户数据目录（asar 内不可写）
// macOS → ~/Library/Application Support/CDown，Windows → %APPDATA%/CDown
// 已经显式设置了 TDM_DATA_DIR 就不覆盖：便于做便携版、多实例，以及隔离测试。
if (app.isPackaged && !process.env.TDM_DATA_DIR) {
  process.env.TDM_DATA_DIR = path.join(app.getPath('appData'), 'CDown');
}

const { Queue } = require('../engine/queue');
const config = require('../engine/config');
const sniffer = require('../engine/sniffer');
const douyin = require('../engine/douyin');
const m3u8 = require('../engine/m3u8');
const downloader = require('../engine/downloader');
const limiter = require('../engine/limiter');
const cookies = require('../engine/cookies');
const toolchain = require('../engine/toolchain');
const schedule = require('../engine/schedule');
const updater = require('./updater');
const { UA } = require('../engine/downloader');
const { resolveRevealTarget } = require('./reveal');

let win = null;
const queue = new Queue();

// ---------- 抖音解析器注入 ----------
// 抖音不能交给 yt-dlp：它的 DouyinIE 源码里写着
// `TODO: Run verification challenge code to generate signature cookies` —— 它自己不生成签名，
// 只负责把外部 cookie 拿来用；而实测把浏览器导出的 cookie 喂给它仍然 403。
// 所以这里自己走「隐藏窗口跑 JS 挑战 → 换 s_v_web_id → 调 detail 接口 → 取无水印直链」。
//
// 解析逻辑在 engine/douyin.js（可被端到端探针复用），这里只做队列的接口适配；
// 队列本身不依赖 Electron，因此 queue.js 依然能在 CLI 与单测环境里被 require。
queue.setDouyinResolver((url, opts = {}) => douyin.resolve(url, opts.quality));

// ---------- 网络配置：代理 / 限速 / Cookie ----------
// 三件套集中在一个函数里落地，避免出现「界面走代理、下载却没走」这种最难排查的情况：
//   1) 代理设置进 Chromium session，界面、探测、HLS 分片全部继承；
//   2) HTTP / HLS / 嗅探的 fetch 都注入 session.fetch，从而继承代理与 Chromium 的 TLS 栈
//      （顺带绕过按 TLS 指纹拦截非浏览器客户端的站点）；
//   3) 限速交给全局令牌桶；yt-dlp 与 aria2 各自有独立限速参数，由引擎读取配置后透传。
const viaChromium = (url, init) => session.defaultSession.fetch(url, init);
m3u8.setFetcher(viaChromium);
downloader.setFetcher(viaChromium);
sniffer.setFetcher(viaChromium);

function applyNetwork(cfg) {
  limiter.setLimitKBps(cfg.speedLimitKBps || 0);
  cookies.setPath(cfg.cookiesPath || '');
  try {
    // proxyRules = system 表示跟随系统代理；给出 URL 时覆盖系统设置
    const proxyRules = cfg.proxy ? String(cfg.proxy) : 'system';
    session.defaultSession.setProxy({ proxyRules, proxyBypassRules: '<local>' }).catch(() => {});
  } catch { /* 无 session 环境（CLI/测试）忽略 */ }
}

// 统一的安全发送：窗口可能已被关闭（macOS 关窗后应用仍在运行）
function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}
function isWinAlive() {
  return !!win && !win.isDestroyed();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 860,
    minHeight: 560,
    title: 'CDown - 极速多线程下载器',
    backgroundColor: '#f5f6f8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  // macOS 的菜单栏是全局菜单，setMenuBarVisibility 无效，且隐藏会破坏 Cmd+C/V 等标准快捷键
  if (!IS_MAC) win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => {
    win = null;
    // 抖音解析用的隐藏窗口也要一起收掉。否则它会让 BrowserWindow.getAllWindows()
    // 永远非空 —— 非 macOS 上 window-all-closed 不再触发（关窗后应用退不掉），
    // macOS 上 activate 也不会重建主窗口（点 Dock 图标没反应）。
    // 会话本身存在 persist:cdown-douyin 分区里，下次解析仍能复用已拿到的 s_v_web_id。
    douyin.dispose();
  });
}

// macOS 需要显式的应用菜单，否则 Cmd+Q / Cmd+C / Cmd+V / Cmd+W 等标准行为缺失
function buildMenu() {
  if (!IS_MAC) return;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'windowMenu' }
  ]));
}

// 进度推送：前沿+尾沿节流（400ms）。尾沿保证最后一次状态（如暂停）必达界面，
// 否则暂停事件被节流丢弃后界面会永远停留在「下载中」，只剩暂停按钮。
const PUSH_INTERVAL = 400;
let lastPush = 0;
let pendingPush = null;
function push() {
  if (!isWinAlive()) return;
  const now = Date.now();
  if (now - lastPush >= PUSH_INTERVAL) {
    lastPush = now;
    win.webContents.send('tasks-updated', queue.snapshotAll());
  } else if (!pendingPush) {
    pendingPush = setTimeout(() => {
      pendingPush = null;
      lastPush = Date.now();
      send('tasks-updated', queue.snapshotAll());
    }, PUSH_INTERVAL - (now - lastPush));
  }
}
queue.on('progress', push);
queue.on('done', s => {
  push();
  send('task-done', s);
  // 窗口可能已关闭，setTitle 前必须判活，否则抛 "Object has been destroyed"
  if (isWinAlive()) win.setTitle(`✔ ${s.filename} - CDown`);
});
queue.on('error', s => { push(); send('task-error', s); });
queue.on('add-failed', s => { send('add-failed', s); });

// ---------- 全部完成后关机 ----------
// 只做「提醒 + 延时执行」而不是静默关机：守候式下载往往是过夜任务，
// 用户第二天回来发现电脑关了却不知道是软件干的，体验更糟。
let shutdownTimer = null;
let shutdownPrompting = false;
function resetShutdownState() {
  clearTimeout(shutdownTimer);
  shutdownTimer = null;
  shutdownPrompting = false;
}

function shutdownNow() {
  const [cmd, args] = process.platform === 'win32'
    ? ['shutdown', ['/s', '/t', '0']]
    : process.platform === 'darwin'
      ? ['osascript', ['-e', 'tell app "System Events" to shut down']]
      : ['systemctl', ['poweroff']];
  try { spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref(); } catch { /* 权限不足等，忽略 */ }
}

queue.on('idle', async () => {
  if (!config.load().shutdownWhenDone || shutdownPrompting) return;
  shutdownPrompting = true;
  if (!isWinAlive()) { shutdownNow(); return; }
  const p = dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['立即关机', '取消'],
    defaultId: 1,
    cancelId: 1,
    title: '全部任务已完成',
    message: '全部任务已完成',
    detail: 'CDown 将在 60 秒后自动关机，点「取消」可留在当前界面。'
  });
  shutdownTimer = setTimeout(shutdownNow, 60 * 1000);
  const r = await p;
  clearTimeout(shutdownTimer);
  shutdownTimer = null;
  if (r.response === 0) shutdownNow();
  else shutdownPrompting = false; // 用户取消后，下次全部完成再问一遍
});

ipcMain.handle('tasks:list', async () => { await queue.loadPersisted(); return queue.snapshotAll(); });
ipcMain.handle('tasks:add', async (_e, { url, threads, filename, format, formatExt, quality }) => { resetShutdownState(); const id = await queue.add(url, { threads, filename, format, formatExt, quality }); push(); return id; });
ipcMain.handle('tasks:pause', async (_e, id) => { await queue.pause(id); push(); });
ipcMain.handle('tasks:resume', async (_e, id) => { await queue.resume(id); push(); });
ipcMain.handle('tasks:remove', async (_e, id) => { await queue.remove(id); push(); });
ipcMain.handle('tasks:pauseAll', async () => { await queue.pauseAll(); push(); });
ipcMain.handle('tasks:clearCompleted', async () => { await queue.clearCompleted(); push(); });
ipcMain.handle('tasks:restart', async (_e, id) => { await queue.restart(id); push(); });
ipcMain.handle('tasks:priority', async (_e, { id, priority }) => { await queue.setPriority(id, priority); push(); });
ipcMain.handle('sniff:url', async (_e, url) => sniffer.sniff(url));

// ---------- 更新检查 ----------
ipcMain.handle('update:check', async () => updater.checkForUpdate(app.getVersion()));
ipcMain.handle('shell:openExternal', async (_e, url) => {
  if (!/^https?:\/\//i.test(String(url || ''))) return { ok: false, error: '仅支持 http/https 链接' };
  await shell.openExternal(url);
  return { ok: true };
});

// ---------- 工具链（按需下载可执行文件） ----------
ipcMain.handle('toolchain:status', () => toolchain.status());
ipcMain.handle('toolchain:downloadYtdlp', async () => {
  try {
    const p = await toolchain.downloadYtDlp((got, total) => send('toolchain-progress', { name: 'yt-dlp', got, total }));
    return { ok: true, path: p };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('toolchain:downloadFfmpeg', async () => {
  try {
    const p = await toolchain.downloadFfmpeg((got, total) => send('toolchain-progress', { name: 'ffmpeg', got, total }));
    return { ok: true, path: p };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
// Cookie 状态摘要：文件是否还在、多少条可用、哪条最早过期。
// 「导出的文件放错位置 / cookie 早就过期」是登录态失效最常见的两种原因。
ipcMain.handle('cookies:status', () => cookies.describe());

// ---------- 定时下载 ----------
// 20 秒轮询：跨过整分（例如系统休眠后恢复）也能命中，同一分钟用 key 去重。
// 只按本地时间比对「时:分」，不依赖系统 cron（Windows 没有），也不必保持应用最小化。
let scheduleTimer = null;
let scheduleLastKey = '';
function startScheduler() {
  clearInterval(scheduleTimer);
  scheduleTimer = setInterval(async () => {
    const cfg = config.load();
    if (!cfg.scheduleStart && !cfg.scheduleStop) return;
    const now = new Date();
    const action = schedule.actionAt(now, { start: cfg.scheduleStart, stop: cfg.scheduleStop });
    if (!action) return;
    const key = `${now.toDateString()} ${now.getHours()}:${now.getMinutes()}`;
    if (key === scheduleLastKey) return;
    scheduleLastKey = key;
    if (action === 'start') await queue.resumeAll();
    else await queue.pauseAll();
    push();
    send('schedule-fired', { action });
  }, 20000);
}

// ---------- 链接类型预检 ----------
// 用户经常把「视频详情页 / 文章页」当下载地址粘进来，那种地址确实返回 200，
// 于是会被当成普通文件存成一个 .bin —— 任务显示成功，产物却是废文件。
// 这里在入队前先问一句"你到底返回什么"，比下完再发现划算得多。
// 走 Chromium 网络栈：既绕开按 TLS 指纹拦截的站点，也和真正下载时的行为一致。
ipcMain.handle('probe:url', async (_e, url) => {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return { ok: false, error: '仅支持 http/https 链接' };
  try {
    const resp = await session.defaultSession.fetch(u, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'user-agent': UA, accept: '*/*', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' }
    });
    const contentType = resp.headers.get('content-type') || '';
    const len = Number(resp.headers.get('content-length'));
    // 只要响应头，正文立刻丢弃 —— 否则这里会把整个文件白白拉一遍
    await resp.body?.cancel().catch(() => {});
    return { ok: true, status: resp.status, contentType, size: len > 0 ? len : -1, finalUrl: resp.url };
  } catch (e) {
    return { ok: false, error: String((e && (e.message || e)) || '探测失败') };
  }
});
ipcMain.handle('tasks:exportLinks', async () => {
  const opts = {
    title: '导出任务链接',
    defaultPath: 'cdown-links.txt',
    filters: [{ name: '文本文件', extensions: ['txt'] }]
  };
  // 无窗口时（macOS 关窗后应用仍在运行）不传父窗口，避免抛错
  const r = isWinAlive() ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (r.canceled || !r.filePath) return null;
  const lines = queue.snapshotAll().map(t => t.url).join('\n');
  fs.writeFileSync(r.filePath, lines, 'utf8');
  return r.filePath;
});

ipcMain.handle('config:get', () => config.load());
// 版本号由主进程提供，避免界面里写死的版本号和 package.json 长期漂移
ipcMain.handle('app:version', () => app.getVersion());

// 抖音链接预解析：给界面列出清晰度档位，让用户在添加前就能选。
// 只读操作，不产生任务；失败时把错误原文回传，界面直接 toast。
ipcMain.handle('douyin:extract', async (_e, url) => {
  try {
    const r = await douyin.extract(url);
    return {
      ok: true,
      id: r.id,
      author: r.author,
      desc: r.desc,
      durationMs: r.durationMs,
      music: r.music,
      cover: r.cover,
      isImages: r.isImages,
      imageCount: r.images.length,
      variants: r.variants.map(v => ({ label: v.label, width: v.width, height: v.height, size: v.size, codec: v.codec }))
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle('config:set', (_e, patch) => {
  const cfg = config.save(patch);
  if ('clipboardMonitor' in patch) startClipboardMonitor();
  if ('serverPort' in patch) startApiServer();
  if ('speedLimitKBps' in patch || 'proxy' in patch || 'cookiesPath' in patch) applyNetwork(cfg);
  return cfg;
});
ipcMain.handle('dialog:chooseDir', async () => {
  const opts = { properties: ['openDirectory'] };
  const r = isWinAlive() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? null : r.filePaths[0];
});
// Cookie 文件选择：cookies.txt 通常没有固定扩展名，过滤只做提示不做限制
ipcMain.handle('dialog:chooseCookie', async () => {
  const opts = {
    properties: ['openFile'],
    filters: [{ name: 'Cookie 文本', extensions: ['txt', 'cookies'] }, { name: '全部文件', extensions: ['*'] }]
  };
  const r = isWinAlive() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? null : r.filePaths[0];
});
// 在访达/资源管理器里定位任务文件。
//
// 原实现只有一行 shell.showItemInFolder(p)，而该 API 对「不存在的路径」是**静默无反应**的
// —— 用户点了图标什么都不会发生，也没有任何提示。路径解析的三级降级逻辑放在
// ./reveal.js 里（不依赖 Electron，可单测），这里只负责调用系统 API 并把结果回传界面。
ipcMain.handle('shell:showItem', async (_e, p) => {
  const r = await resolveRevealTarget(p);
  if (!r.ok) return r;
  if (r.mode === 'open-dir') {
    const err = await shell.openPath(r.path);
    if (err) return { ok: false, error: `打开目录失败：${err}` };
  } else {
    shell.showItemInFolder(r.path);
  }
  return r;
});
ipcMain.handle('clipboard:markHandled', () => { lastClipboard = clipboard.readText(); });
ipcMain.handle('clipboard:copyText', (_e, text) => clipboard.writeText(String(text || '')));

// ---------- 剪贴板监听 ----------
let lastClipboard = '';
let clipboardTimer = null;
// 判定逻辑抽在 ./clipboard-url.js（纯函数、可单测），这里只用
const { isDownloadableUrl } = require('./clipboard-url');
function startClipboardMonitor() {
  clearInterval(clipboardTimer);
  if (!config.load().clipboardMonitor) return;
  clipboardTimer = setInterval(() => {
    if (!isWinAlive()) return;
    const text = (clipboard.readText() || '').trim();
    if (!text || text === lastClipboard) return;
    lastClipboard = text;
    if (!isDownloadableUrl(text)) return;
    // 已存在相同 URL 的任务则不重复询问
    const exists = queue.snapshotAll().some(t => t.url === text);
    if (exists) return;
    win.webContents.send('clipboard-url', text);
  }, 1200);
}

// ---------- 本地 API 服务（浏览器扩展通信，仅监听 127.0.0.1） ----------
const http = require('http');
let apiServer = null;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...CORS });
  res.end(JSON.stringify(obj));
}
function startApiServer() {
  if (apiServer) { try { apiServer.close(); } catch { /* 忽略 */ } apiServer = null; }
  const port = config.load().serverPort || 8780;
  apiServer = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    const urlPath = (req.url || '/').split('?')[0];
    if (req.method === 'GET' && urlPath === '/status') {
      return json(res, 200, { ok: true, name: 'CDown', version: app.getVersion() });
    }
    if (req.method === 'POST' && urlPath === '/add') {
      let body = '';
      req.on('data', c => { body += c; if (body.length > 64 * 1024) req.destroy(); });
      req.on('end', async () => {
        try {
          const { url, threads, filename } = JSON.parse(body || '{}');
          if (!url || !/^https?:\/\//i.test(url)) return json(res, 400, { ok: false, error: '无效的 URL' });
          const id = await queue.add(url, { threads: threads ? Number(threads) : undefined, filename });
          push();
          send('task-added-external', { id, url });
          json(res, 200, { ok: true, id });
        } catch (e) {
          json(res, 500, { ok: false, error: e.message });
        }
      });
      return;
    }
    json(res, 404, { ok: false, error: 'Not Found' });
  });
  apiServer.on('error', e => console.error(`[api] 本地服务启动失败 (端口 ${port}):`, e.code));
  apiServer.listen(port, '127.0.0.1', () => console.log(`[api] 本地服务: http://127.0.0.1:${port}`));
}

app.whenReady().then(async () => {
  await queue.loadPersisted();
  // 代理 / 限速 / Cookie 必须在创建窗口与任何下载前生效
  applyNetwork(config.load());
  buildMenu();
  // 开发模式下 Dock 显示 Electron 图标，用项目图标替换
  if (IS_MAC && !app.isPackaged && app.dock) {
    const iconPath = path.join(__dirname, '..', '..', 'build', 'icon.png');
    if (fs.existsSync(iconPath)) {
      try { app.dock.setIcon(nativeImage.createFromPath(iconPath)); } catch { /* 忽略图标设置失败 */ }
    }
  }
  createWindow();
  startClipboardMonitor();
  startApiServer();
  startScheduler();
  // 启动 6 秒后静默检查更新：不与首屏加载抢带宽，失败也不打扰用户
  if (config.load().autoCheckUpdate !== false) {
    setTimeout(async () => {
      const r = await updater.checkForUpdate(app.getVersion());
      if (r.ok && r.hasUpdate) send('update-available', r);
    }, 6000);
  }
  // 用主窗口引用判断，而不是 BrowserWindow.getAllWindows().length：
  // 抖音解析的隐藏窗口会让后者恒为非零，导致点 Dock 图标重建不出窗口。
  app.on('activate', () => { if (!isWinAlive()) createWindow(); });
});

// macOS 惯例：关闭窗口不退出应用，下载任务继续后台跑，点 Dock 图标可重新唤起窗口。
// Windows / Linux 保持原行为（关窗即退出并暂停任务）。
app.on('window-all-closed', () => {
  if (IS_MAC) return;
  queue.pauseAll();
  app.quit();
});

// 真正退出前统一暂停，保证断点元数据落盘；同时关掉抖音那个隐藏会话窗口
app.on('before-quit', () => { clearInterval(scheduleTimer); queue.pauseAll(); douyin.dispose(); });
