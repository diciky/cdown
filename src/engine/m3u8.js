// TDM Fast - HLS (m3u8) 分片流下载器
// 流程：解析 m3u8 (主播放列表选最高码率) -> 并发下载 ts/fMP4 分片 -> ffmpeg 合并 MP4
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { UA, fmtBytes } = require('./downloader');
const cookies = require('./cookies');
const limiter = require('./limiter');

function findFfmpeg(cfg) {
  if (cfg.ffmpegBin && fs.existsSync(cfg.ffmpegBin)) return cfg.ffmpegBin;
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates = [path.join(__dirname, '..', '..', 'bin', name)];
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'bin', name));
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return 'ffmpeg'; // 依赖 PATH
}

// ---------- HTTP 取数：可注入 ----------
// 有些站点（典型是 Cloudflare 前置）按 TLS 指纹拦截非浏览器客户端：
// Node 原生 fetch 连握手都过不去，直接 ECONNRESET（报错只剩一句 "fetch failed"），
// 而 Chromium 网络栈能正常拿到。实测 media.huangguotv.com 就是这种。
//
// 所以这里留一个注入点：主进程注入基于 Electron session.fetch 的实现（Chromium 栈），
// 未注入时（CLI / 单测 / 无 Electron 环境）退回 Node 原生 fetch。
// 这样 m3u8.js 本身仍然不依赖 Electron。
let fetchImpl = null;
function setFetcher(fn) { fetchImpl = typeof fn === 'function' ? fn : null; }
function httpFetch(url, init) { return (fetchImpl || fetch)(url, init); }

// undici 把底层错误都包成一句 "fetch failed"，把真正的原因（cause）丢了，
// 用户只看到「下载失败」根本无从判断。这里把 cause 里的错误码提出来。
function describeFetchError(e) {
  const cause = e && e.cause;
  const code = (cause && (cause.code || cause.errno)) || '';
  const msg = (cause && cause.message) || (e && e.message) || '未知错误';
  if (/ECONNRESET|EPIPE|ECONNREFUSED/.test(code) || /socket hang up|ECONNRESET/i.test(msg)) {
    return `${code || msg}（对端主动断开连接，该站点可能按 TLS 指纹拦截了非浏览器客户端）`;
  }
  if (/CERT|SSL|TLS/i.test(code) || /certificate|SSL|TLS/i.test(msg)) {
    return `${code || msg}（TLS 握手失败）`;
  }
  return code ? `${code}: ${msg}` : msg;
}

// 4xx 时把站点写在响应体里的原因带出来。
// 短剧站对未解锁的分集回 403 + 一句「没有观看权限」，对过期 token 回 403 + 「凭证无效」——
// 这两种情况和网络故障完全不是一回事，混成一句 "HTTP 403" 只会让用户白折腾。
function describeHttpFailure(status, body) {
  const raw = String(body || '');
  // 只取短小的可读文本，避免把二进制或整页 HTML 塞进错误里
  const brief = /^[\s\S]{0,120}$/.test(raw) && !/<\/?[a-z][\s\S]*>/i.test(raw)
    ? raw.replace(/\s+/g, ' ').trim()
    : '';
  let hint = '';
  if (status === 401 || status === 403) hint = '（站点拒绝了访问：该内容可能需要登录 / 付费解锁，或链接已过期）';
  else if (status === 404 || status === 410) hint = '（播放地址已失效，请用「嗅探」重新抓取）';
  else if (status >= 500) hint = '（站点服务器异常，可稍后重试）';
  return `HTTP ${status}${brief ? ' ' + brief : ''}${hint}`;
}

// 解析 #EXT-X-KEY / #EXT-X-MAP 的属性列表，例如：
//   METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000001
function parseAttrs(line) {
  const out = {};
  const body = line.slice(line.indexOf(':') + 1);
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(body))) {
    let v = m[2];
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

function parseM3u8(text, baseUrl) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.some(l => l.startsWith('#EXT-X-STREAM-INF'))) {
    // 主播放列表：选带宽最高的变体
    let best = null, bestBw = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
        const bw = Number((lines[i].match(/BANDWIDTH=(\d+)/) || [])[1] || 0);
        const uri = lines[i + 1] && !lines[i + 1].startsWith('#') ? lines[i + 1] : null;
        if (uri && bw >= bestBw) { bestBw = bw; best = uri; }
      }
    }
    if (!best) throw new Error('主播放列表中未找到可用的流');
    return { isMaster: true, playlistUrl: new URL(best, baseUrl).href };
  }

  const segments = [];
  const keys = [];       // 与 segments 一一对应的密钥（或 null）
  let mediaSeq = 0;
  let currentKey = null; // { method, uri, iv }
  let initSeg = null;
  for (const line of lines) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE')) {
      mediaSeq = Number(line.split(':')[1]) || 0;
    } else if (line.startsWith('#EXT-X-KEY')) {
      const a = parseAttrs(line);
      const method = (a.METHOD || '').toUpperCase();
      if (method === 'NONE') currentKey = null;
      else currentKey = {
        method,
        uri: a.URI ? new URL(a.URI, baseUrl).href : null,
        iv: a.IV || null
      };
    } else if (line.startsWith('#EXT-X-MAP')) {
      const a = parseAttrs(line);
      if (a.URI) initSeg = new URL(a.URI, baseUrl).href;
    } else if (!line.startsWith('#')) {
      segments.push(new URL(line, baseUrl).href);
      keys.push(currentKey);
    }
  }
  // 加密方式：取第一个非 NONE 的 METHOD，供上层判断是否需要解密/委派
  const method = (keys.find(k => k && k.method) || {}).method || null;
  return {
    isMaster: false, segments, keys, mediaSeq, initSeg,
    encrypted: method ? `METHOD=${method}` : null,
    method
  };
}

/** AES-128-CBC 解密一个分片。IV 缺省时按 HLS 规范用「媒体序号」的大端 16 字节。 */
function decryptAes128(buf, key, ivHex, seq) {
  let iv;
  if (ivHex) {
    const hex = String(ivHex).replace(/^0x/i, '');
    iv = Buffer.from(hex.padStart(32, '0').slice(-32), 'hex');
  } else {
    iv = Buffer.alloc(16);
    iv.writeBigUInt64BE(BigInt(seq >>> 0), 8);
  }
  const d = crypto.createDecipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([d.update(buf), d.final()]);
}

class HlsDownloader extends EventEmitter {
  constructor(opts) {
    super();
    this.id = opts.id;
    this.url = opts.url;
    this.headers = { 'user-agent': UA, ...(opts.headers || {}) };
    this.filePath = opts.filePath; // 最终 .mp4
    this.workDir = opts.filePath + '.hls.tmp';
    this.threads = Math.max(2, Math.min(32, opts.threads || 16));
    this.status = 'idle';
    this.error = null;
    this.segments = [];
    // 与 segments 对齐的密钥表（AES-128 流每段可能换 key），null 表示该段未加密
    this.segKeys = [];
    this.mediaSeq = 0;       // EXT-X-MEDIA-SEQUENCE，缺省 IV 要用它算序号
    this._initSeg = null;    // EXT-X-MAP 初始化分片（fMP4）
    this._keyCache = new Map();
    // 已完成分片按「下标」记录，而不是按 URL。
    // 直播/插播场景下播放列表里会出现重复 URI，用 URL 去重会把两个分片当成一个：
    // 进度永远到不了 100%，且合并清单会引用不存在的分片文件导致 ffmpeg 失败。
    this.done = new Set();
    this.downloaded = 0;
    this.size = -1; // HLS 无法预知总大小
    this.speed = 0;
    this._speedWindow = [];
    this._stopped = true;
    this._metaPath = opts.filePath + '.hlsmeta.json';
    this.logs = [];
  }

  snapshot() {
    return {
      kind: 'hls', id: this.id, status: this.status,
      filename: path.basename(this.filePath), filePath: this.filePath, url: this.url,
      size: this.size, sizeText: '-', downloaded: this.downloaded,
      speed: this.speed, speedText: `${fmtBytes(this.speed)}/s`,
      progress: this.segments.length ? Number(((this.done.size / this.segments.length) * 100).toFixed(1)) : 0,
      threads: this.threads, activeThreads: this._active, segments: this.segments.length,
      segDetail: [], logs: this.logs || [], error: this.error
    };
  }

  _emitProgress() {
    const now = Date.now();
    this._speedWindow.push({ t: now, b: this.downloaded });
    while (this._speedWindow.length > 2 && now - this._speedWindow[0].t > 2000) this._speedWindow.shift();
    const first = this._speedWindow[0];
    const dt = (now - first.t) / 1000;
    if (dt > 0.3) this.speed = Math.max(0, (this.downloaded - first.b) / dt);
    this.emit('progress', this.snapshot());
  }

  async start() {
    if (this.status === 'downloading' || this.status === 'completed') return;
    this.status = 'probing'; this._emitProgress();
    try {
      // 恢复
      try {
        const meta = JSON.parse(await fsp.readFile(this._metaPath, 'utf8'));
        if (meta.url === this.url) {
          this.segments = meta.segments;
          this.segKeys = Array.isArray(meta.keys) ? meta.keys : this.segments.map(() => null);
          this.mediaSeq = Number(meta.mediaSeq) || 0;
          this._initSeg = meta.initSeg || null;
          // 兼容旧格式：早期版本 done 里存的是分片 URL，新格式存下标
          const raw = meta.done || [];
          this.done = new Set(raw.map(v => (typeof v === 'number' ? v : this.segments.indexOf(v))).filter(i => i >= 0));
          this.downloaded = meta.downloaded;
        }
      } catch { /* 全新开始 */ }

      if (this.segments.length === 0) {
        let playlistUrl = this.url;
        for (let hop = 0; hop < 3; hop++) {
          let resp;
          try {
            resp = await httpFetch(playlistUrl, { headers: cookies.withCookies(playlistUrl, this.headers) });
          } catch (e) {
            throw new Error(`m3u8 请求失败: ${describeFetchError(e)}`);
          }
          if (!resp.ok) {
            // 短剧/影视站把「没有观看权限」「凭证无效」直接写在 403 的响应体里。
            // 只报 "HTTP 403" 用户会以为是网络问题，其实是被权限挡了 —— 把原文带出来。
            const detail = await resp.text().catch(() => '');
            throw new Error(`m3u8 请求失败: ${describeHttpFailure(resp.status, detail)}`);
          }
          const text = await resp.text();
          // 防盗链站点在 token 过期或缺少 Referer 时会回一个网页而不是 4xx。
          // 那样直接当播放列表解析只会得到"未解析到任何分片"，对用户毫无指引。
          // 正常播放列表的首行一定是 #EXTM3U，所以用它排除「内容类型标错」的误判。
          const ctype = resp.headers.get('content-type') || '';
          if (/text\/html|application\/xhtml/i.test(ctype) && !text.trimStart().startsWith('#EXTM3U')) {
            throw new Error('这个地址返回的是网页而不是 m3u8 播放列表（链接可能已过期、或需要 Referer）。请用「嗅探」重新抓取页面里的播放地址。');
          }
          const parsed = parseM3u8(text, playlistUrl);
          if (parsed.isMaster) { playlistUrl = parsed.playlistUrl; continue; }
          if (parsed.method && parsed.method !== 'AES-128') {
            // SAMPLE-AES / AES-CTR 等：内置只实现 AES-128-CBC，其余交给 yt-dlp（若有）
            const ytdlp = require('./ytdlp');
            if (ytdlp.findBinary()) return this._delegateToYtDlp();
            throw new Error(`该 HLS 流使用 ${parsed.method} 加密，内置解密只支持 AES-128，请安装 yt-dlp 后重试`);
          }
          // AES-128 由内置解密处理：自己实现的好处是不依赖 yt-dlp，
          // 也避免「装个工具就能下」这种把问题推给用户的提示。
          this.segments = parsed.segments;
          this.segKeys = parsed.keys;
          this.mediaSeq = parsed.mediaSeq;
          this._initSeg = parsed.initSeg;
          break;
        }
        if (this.segments.length === 0) throw new Error('未解析到任何分片');
      }
      await fsp.mkdir(this.workDir, { recursive: true });
      // fMP4 流的初始化分片要先落盘，合并时作为第一段参与 concat
      if (this._initSeg) await this._downloadInitSegment();
      this.status = 'downloading';
      this._stopped = false;
      this._active = 0;
      this._runWorkers();
    } catch (e) {
      this.status = 'error'; this.error = e.message;
      this.emit('error', this.snapshot());
    }
  }

  _delegateToYtDlp() {
    const ytdlp = require('./ytdlp');
    const d = new ytdlp.YtDlpDownloader({ id: this.id, url: this.url, filePath: this.filePath, headers: this.headers });
    d.on('progress', s => this.emit('progress', { ...this.snapshot(), ...s, kind: 'hls' }));
    // 必须把 yt-dlp 回报的真实 filePath/filename 透传出去：
    // yt-dlp 会自己决定容器后缀（.mp4/.mkv/.webm），只发 this.snapshot() 会让
    // 任务记录停留在下载前的旧路径，磁盘上真实文件与记录对不上，「打开所在文件夹」随即失效。
    d.on('done', s => {
      this.status = 'completed';
      if (s && s.filePath) this.filePath = s.filePath;
      this.emit('done', { ...this.snapshot(), ...(s || {}) });
    });
    d.on('error', s => { this.status = 'error'; this.error = s.error; this.emit('error', this.snapshot()); });
    d.start();
  }

  async _runWorkers() {
    while (this._stopped === false) {
      if (this.status === 'error') return; // 已有分片彻底失败，停止继续派发
      const pending = [];
      for (let i = 0; i < this.segments.length; i++) if (!this.done.has(i)) pending.push(i);
      const running = this._active;
      const idle = this.threads - running;
      if (pending.length === 0 && running === 0) { this._merge(); return; }
      if (idle <= 0) { await new Promise(r => setTimeout(r, 150)); continue; }
      const batch = pending.slice(0, idle);
      batch.forEach(i => this._fetchSegment(i));
      await new Promise(r => setTimeout(r, 100));
    }
  }

  // 初始化分片（fMP4 的 moov 等）：体积很小，失败直接算任务失败 ——
  // 缺了它，后面所有分片都无法被播放器/ffmpeg 解析。
  async _downloadInitSegment() {
    const resp = await httpFetch(this._initSeg, { headers: cookies.withCookies(this._initSeg, this.headers) });
    if (!resp.ok) throw new Error(`初始化分片请求失败 HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    await fsp.writeFile(path.join(this.workDir, 'init.seg'), buf);
  }

  async _getKey(key) {
    if (!key || !key.uri) throw new Error('播放列表声明了加密，但没有给出密钥地址（URI）');
    if (this._keyCache.has(key.uri)) return this._keyCache.get(key.uri);
    const resp = await httpFetch(key.uri, { headers: cookies.withCookies(key.uri, this.headers) });
    if (!resp.ok) throw new Error(`密钥请求失败 HTTP ${resp.status}（密钥可能也需要 Cookie/Referer）`);
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length !== 16) throw new Error(`密钥长度异常：${buf.length} 字节（AES-128 应为 16 字节）`);
    this._keyCache.set(key.uri, buf);
    return buf;
  }

  async _fetchSegment(idx) {
    this._active = (this._active || 0) + 1;
    const url = this.segments[idx];
    try {
      let resp;
      try {
        resp = await httpFetch(url, { headers: cookies.withCookies(url, this.headers) });
      } catch (e) {
        throw new Error(describeFetchError(e));
      }
      if (!resp.ok) throw new Error(`分片请求失败 HTTP ${resp.status}`);
      let buf = Buffer.from(await resp.arrayBuffer());
      // AES-128：密钥按段的序号（mediaSeq + idx）推导缺省 IV
      const key = this.segKeys[idx];
      if (key && key.method === 'AES-128') {
        const keyBuf = await this._getKey(key);
        try {
          buf = decryptAes128(buf, keyBuf, key.iv, this.mediaSeq + idx);
        } catch (e) {
          throw new Error(`分片解密失败：${e.message}（密钥可能已过期，用「嗅探」重新抓取播放地址）`);
        }
      }
      await limiter.take(buf.length);
      const name = String(idx).padStart(6, '0') + '.seg';
      await fsp.writeFile(path.join(this.workDir, name), buf);
      this.done.add(idx);
      this.downloaded += buf.length;
      this._emitProgress();
      this._persistDebounced();
    } catch (e) {
      if (!this._stopped) {
        // 单分片失败重试 2 次后放弃整个任务
        this._segRetry = this._segRetry || new Map();
        const n = (this._segRetry.get(idx) || 0) + 1;
        this._segRetry.set(idx, n);
        if (n >= 3) {
          // 必须同时置 _stopped：否则 _runWorkers 的 while 循环会一直把这个分片当 pending，
          // 无限重发请求（既打爆对端也永远退不出循环）。
          this._stopped = true;
          this.status = 'error';
          this.error = `分片 ${idx + 1} 下载失败: ${e.message}（已重试 ${n - 1} 次）`;
          this.emit('error', this.snapshot());
        }
      }
    } finally {
      this._active = Math.max(0, this._active - 1);
    }
  }

  _persistDebounced() {
    if (this._persistT) return;
    this._persistT = setTimeout(async () => {
      this._persistT = null;
      await fsp.writeFile(this._metaPath, JSON.stringify({
        url: this.url, segments: this.segments, done: [...this.done], downloaded: this.downloaded,
        keys: this.segKeys, mediaSeq: this.mediaSeq, initSeg: this._initSeg
      })).catch(() => {});
    }, 2000);
  }

  async _merge() {
    try {
      const ffmpeg = findFfmpeg(require('./config').load());
      const listFile = path.join(this.workDir, 'list.txt');
      const names = this.segments.map((_, i) => `file '${String(i).padStart(6, '0')}.seg'`);
      if (this._initSeg && fs.existsSync(path.join(this.workDir, 'init.seg'))) names.unshift("file 'init.seg'");
      await fsp.writeFile(listFile, names.join('\n'));
      this.status = 'merging'; this._emitProgress();
      await new Promise((resolve, reject) => {
        const p = spawn(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', this.filePath], { windowsHide: true });
        let errBuf = '';
        p.stderr?.on('data', d => { errBuf += d; });
        p.on('exit', code => code === 0 ? resolve() : reject(new Error(`ffmpeg 退出码 ${code}${errBuf.trim() ? ': ' + errBuf.trim().split('\n').pop().slice(0, 200) : ''}`)));
        p.on('error', err => reject(new Error(err.code === 'ENOENT'
          ? '未找到 ffmpeg，HLS 分片合并需要它。macOS 可执行 brew install ffmpeg，或把 ffmpeg 放到项目 bin/ 目录'
          : err.message)));
      });
      await fsp.rm(this.workDir, { recursive: true, force: true });
      await fsp.unlink(this._metaPath).catch(() => {});
      this.status = 'completed'; this.speed = 0;
      this.emit('done', this.snapshot());
    } catch (e) {
      this.status = 'error'; this.error = `合并失败: ${e.message}`;
      this.emit('error', this.snapshot());
    }
  }

  pause() {
    this._stopped = true;
    this.status = 'paused'; this.speed = 0;
    this._persistDebounced();
    this.emit('progress', this.snapshot());
  }

  async remove() {
    this.pause();
    await fsp.rm(this.workDir, { recursive: true, force: true }).catch(() => {});
    await fsp.unlink(this._metaPath).catch(() => {});
    await fsp.unlink(this.filePath).catch(() => {});
  }
}

module.exports = {
  HlsDownloader, parseM3u8, parseAttrs, decryptAes128, findFfmpeg, setFetcher,
  describeFetchError, describeHttpFailure
};
