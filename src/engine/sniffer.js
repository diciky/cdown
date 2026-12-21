// CDown - 网址嗅探引擎：输入任意网址 → 解析页面 → 列出可下载的文件/视频
// 三条通道：
//   1) 输入本身是直链文件 → 直接返回
//   2) 视频站点 / 普通页面兜底 → yt-dlp -J 全站解析（覆盖 1800+ 站点）
//   3) 普通网页 → 抓取 HTML，解析 <video>/<audio>/<source>/og:video 标签
//      + 全文扫描媒体/文件直链（含内嵌 JS）+ 相对路径资源
const { UA } = require('./downloader');
const cookies = require('./cookies');

// 与 downloader/m3u8 一致：主进程注入 Chromium 网络栈后，
// 嗅探也能走代理、并绕过按 TLS 指纹拦截的站点。
let fetchImpl = null;
function setFetcher(fn) { fetchImpl = typeof fn === 'function' ? fn : null; }
function httpFetch(url, init) { return (fetchImpl || fetch)(url, init); }

const MEDIA_EXTS = ['m3u8', 'mpd', 'mp4', 'm4s', 'ts', 'flv', 'webm', 'mkv', 'mov', 'avi', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'wav', 'opus'];
const FILE_EXTS = ['zip', 'rar', '7z', 'gz', 'tar', 'pdf', 'exe', 'msi', 'dmg', 'apk', 'iso', 'torrent', 'epub', 'srt', 'csv', 'xlsx', 'docx', 'pptx'];
const ALL_EXTS = [...MEDIA_EXTS, ...FILE_EXTS];
const ALL_EXT_RE = new RegExp(`\\.(${ALL_EXTS.join('|')})(\\?|#|$)`, 'i');

const VIDEO_SITES = ['youtube.com', 'youtu.be', 'bilibili.com', 'b23.tv', 'x.com', 'twitter.com', 'tiktok.com', 'douyin.com', 'reddit.com',
  'ixigua.com', 'youku.com', 'v.qq.com', 'iqiyi.com', 'weibo.com', 'weibo.cn', 'twitch.tv', 'vimeo.com', 'instagram.com', 'facebook.com'];

function isDirectFile(url) { return ALL_EXT_RE.test(url.split('#')[0]); }
function isVideoSite(url) { const u = url.toLowerCase(); return VIDEO_SITES.some(s => u.includes(s)); }

function extOf(url) { return (url.match(ALL_EXT_RE) || [])[1] || null; }

function typeOfExt(ext) {
  if (!ext) return '文件';
  const e = ext.toLowerCase();
  if (MEDIA_EXTS.includes(e)) return '媒体';
  return '文件';
}

// 列表里展示的文件名。
// index.m3u8 / playlist.m3u8 这种名字完全没有辨识度 —— 一个页面里出现多个分集时，
// 每行都叫「index.m3u8」等于没写。这类名字补一级父目录（…/5180/index.m3u8）。
const GENERIC_STEM_RE = /^(?:index|playlist|master|main|prog_index|manifest)\.(?:m3u8|mpd)$/i;
function fileLabel(url) {
  // 只取 pathname 的层级，别把协议和主机当成「父目录」
  // （否则 https://x.com/index.m3u8 会被拼成 x.com/index.m3u8）
  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = String(url || '').split('#')[0].split('?')[0];
  }
  const parts = pathname.split('/').filter(Boolean);
  const last = decodeURIComponent(parts.pop() || String(url || ''));
  if (GENERIC_STEM_RE.test(last) && parts.length) {
    return decodeURIComponent(parts.pop()) + '/' + last;
  }
  return last;
}

// ---------- 「页面被锁住」的识别 ----------
// 短剧站常见的分集权限：前几集免费，往后要登录 / 金币解锁 / 会员。
// 这种页面和「页面里确实没有媒体」表现完全不同 —— 播放器还在，但站点根本不下发
// 播放地址（实测 mangguomogaiduanju.com 第 4 集起 data-m3u8 直接是空值，
// 服务端对 /v/<id>/index.m3u8 回 403「没有观看权限」）。
// 不区分这两种情况的话，用户只会看到「未发现可下载内容」，以为是软件没抓到。
const LOCK_HINTS = /(没有观看权限|金币解锁|VIP\s*也需要付费|付费解锁|购买后观看|开通会员|请先登录|登录后观看|余额不足)/;

function looksLocked(html) {
  return LOCK_HINTS.test(String(html || ''));
}

const LOCKED_MSG = '这一集需要登录 / 金币解锁 / 会员才能看 —— 站点没有下发播放地址，CDown 无法绕过站点的权限校验';

// ---------- 抓取页面（带超时 + GBK/UTF-8 自适应） ----------
async function fetchPage(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await httpFetch(url, {
      signal: ctrl.signal, redirect: 'follow',
      headers: cookies.withCookies(url, {
        'User-Agent': UA,
        'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      })
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const ctype = resp.headers.get('content-type') || '';
    // 内容本体不是 HTML（如图片/二进制）就无需解析
    if (ctype && !/text\/html|application\/xhtml|text\/plain|application\/json|xml/i.test(ctype)) {
      return { url: resp.url, html: '', ctype };
    }
    const buf = await resp.arrayBuffer();
    const cap = buf.byteLength > 3 * 1024 * 1024 ? buf.slice(0, 3 * 1024 * 1024) : buf;
    let text = new TextDecoder('utf-8').decode(cap);
    const head = text.slice(0, 2000);
    if (/charset=["']?(gb2312|gbk)/i.test(head) || /charset=["']?(gb2312|gbk)/i.test(ctype)) {
      try { text = new TextDecoder('gbk').decode(cap); } catch { /* 解码器缺失时保持 UTF-8 */ }
    }
    return { url: resp.url, html: text, ctype };
  } finally { clearTimeout(timer); }
}

// ---------- HTML 解析 ----------
function extractFromHtml(pageUrl, html) {
  const results = new Map(); // abs url -> item
  const add = (u, how) => {
    if (!u) return;
    u = u.replace(/\\u002f/gi, '/').replace(/\\\//g, '/').trim();
    if (u.startsWith('//')) u = 'https:' + u;
    try {
      const abs = new URL(u, pageUrl).href;
      if (!/^https?:/i.test(abs)) return;
      if (!results.has(abs)) results.set(abs, { url: abs, how });
    } catch { /* 非法 URL 忽略 */ }
  };

  let m;
  // 1) <video>/<audio>/<source> src
  const tagRe = /<(?:video|audio|source)[^>]+?src=["']([^"']+)["']/gi;
  while ((m = tagRe.exec(html))) add(m[1], '播放器');
  // 2) og:video / og:audio meta
  const metaRe = /<meta[^>]+?property=["'](?:og:video(?::(?:url|secure_url))?|og:audio(?::url)?)["'][^>]+?content=["']([^"']+)["']/gi;
  while ((m = metaRe.exec(html))) add(m[1], '播放器');
  // 3) 全文扫描绝对直链（含内嵌 JS 里的 m3u8/mp4 等）
  const urlRe = /https?:\/\/[^\s"'<>()\\[\]{}]+/gi;
  while ((m = urlRe.exec(html))) {
    const u = m[0].replace(/[),;'"]+$/, '');
    if (ALL_EXT_RE.test(u) && !results.has(u)) results.set(u, { url: u, how: '链接' });
  }
  // 4) 任意「引号包裹、以已知扩展名收尾」的值 —— 兜住所有自定义属性名、JSON 字段与 JS 字符串。
  //
  // 旧实现枚举了 src/href/data-src/data-url/data-video/data-mp4 六个属性名，等于要求
  // 网站作者把属性命名成我们猜中的样子。实测 mangguomogaiduanju.com 写的是
  // `data-m3u8="/v/5180/index.m3u8"` —— 属性名不在名单里、值是相对路径（第 3 条只扫
  // 绝对 URL），于是整页被判成「没有可下载内容」，而播放器明明就靠这个属性取流。
  // 改成只看「值长什么样」，不再关心属性叫什么。
  const quotedRe = new RegExp(
    `["']([^"'\\s<>]{1,2048}?\\.(?:${ALL_EXTS.join('|')})(?:\\?[^"'\\s<>]*)?)["']`, 'gi'
  );
  while ((m = quotedRe.exec(html))) add(m[1], '页面数据');
  return [...results.values()];
}

// ---------- yt-dlp 全站解析 ----------
async function sniffViaYtdlp(url) {
  const ytdlp = require('./ytdlp');
  const info = await ytdlp.probeFormats(url); // { title, extractor, items[] }
  // 首项固定为"最佳画质"（不指定格式，由 yt-dlp 自动选择并合并）
  const items = [{
    formatId: null, ext: 'mp4',
    label: `最佳画质（自动合并音视频）${info.title ? ' · ' + info.title : ''}`,
    size: null, type: '推荐', url
  }, ...info.items];
  return { kind: 'video', title: info.title, extractor: info.extractor, items };
}

// ---------- 主入口 ----------
async function sniff(url) {
  url = String(url || '').trim();
  const out = { url, kind: 'page', items: [], error: null, title: null, extractor: null };
  let parsed;
  try { parsed = new URL(url); } catch { out.error = '无效的网址'; return out; }
  if (!/^https?:$/i.test(parsed.protocol)) { out.error = '仅支持 http/https 链接'; return out; }

  // 通道 1：输入本身是直链文件
  if (isDirectFile(url)) {
    const ext = (extOf(url) || 'file').toUpperCase();
    const name = fileLabel(url);
    out.kind = 'direct';
    out.items.push({ url, ext, label: name, size: null, type: '直链文件' });
    return out;
  }

  // 通道 2：已知视频站点直接走 yt-dlp（1800+ 站点通用）
  if (isVideoSite(url)) {
    try { return { ...out, ...(await sniffViaYtdlp(url)) }; }
    catch (e) { out.error = `yt-dlp 解析失败：${String(e.message || e).slice(0, 200)}`; return out; }
  }

  // 通道 3：普通网页抓 HTML 解析
  try {
    const { url: finalUrl, html } = await fetchPage(url);
    if (!html) { out.error = '页面内容无法解析（非网页类型）'; return out; }
    const found = extractFromHtml(finalUrl, html);
    out.items = found.map(f => {
      const ext = extOf(f.url);
      return { url: f.url, ext: (ext || 'file').toUpperCase(), label: fileLabel(f.url), size: null, type: typeOfExt(ext), how: f.how };
    }).slice(0, 60);
    // 页面没有直链时，先看是不是权限锁住了 —— 被锁的页面 yt-dlp 也变不出流来，
    // 与其让用户干等十几秒再收到一句「未发现内容」，不如直接说清楚原因。
    if (out.items.length === 0 && looksLocked(html)) {
      out.error = LOCKED_MSG;
      return out;
    }
    // 兜底：页面没有直链时尝试 yt-dlp 通用解析（覆盖内嵌播放器/通用视频站）
    if (out.items.length === 0) {
      try { return { ...out, ...(await sniffViaYtdlp(url)) }; }
      catch { out.error = '未在该页面发现可下载的文件或媒体'; return out; }
    }
    return out;
  } catch (e) {
    out.error = `页面获取失败：${String(e.message || e).slice(0, 200)}`;
    return out;
  }
}

module.exports = { sniff, isDirectFile, isVideoSite, fetchPage, extractFromHtml, fileLabel, looksLocked, LOCKED_MSG, setFetcher };
