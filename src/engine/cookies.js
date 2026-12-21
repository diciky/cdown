// CDown - Cookie 导入（Netscape cookies.txt）
//
// 为什么需要：很多站点「有登录态才下发播放地址或不限速」——
// B站 1080P/大会员、YouTube 会员、短剧站的付费集、部分网盘直链。
// 用浏览器扩展导出的 cookies.txt 喂给 CDown，比让用户理解「AES-128 请装 yt-dlp」
// 有用得多：需要的是身份，不是工具。
//
// 只做最小实现：
//   - 解析 Netscape 格式（Chrome/Edge/Firefox 的导出插件都用这个格式）
//   - 按域名 / 路径 / 过期时间匹配，生成 Cookie 请求头
//   - 文件变化时按 mtime 自动重载（用户重新导出后不用重启）
const fs = require('fs');

let cache = { file: '', mtime: 0, cookies: [] };

// Netscape 每行 7 个字段，制表符分隔：
// domain  flag  path  secure  expiry  name  value
// 以 # 开头的是注释，但 #HttpOnly_ 开头的是真实 cookie 行（Chrome 会这么写）
function parseNetscape(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    let httpOnly = false;
    if (/^#HttpOnly_/.test(line)) {
      httpOnly = true;
      line = line.replace(/^#HttpOnly_/, '');
    } else if (line.startsWith('#')) {
      continue;
    }
    const parts = line.split('\t');
    if (parts.length < 7) continue;
    const [domain, flag, cookiePath, secure, expiry, name, ...rest] = parts;
    const value = rest.join('\t');
    if (!domain || !name) continue;
    out.push({
      domain: domain.toLowerCase(),
      includeSubdomains: String(flag).toUpperCase() === 'TRUE',
      path: cookiePath || '/',
      secure: String(secure).toUpperCase() === 'TRUE',
      expires: Number(expiry) || 0,
      name,
      value,
      httpOnly
    });
  }
  return out;
}

/** 指定 cookies.txt 路径（空字符串表示停用）。文件不存在不报错，只是没有 cookie。 */
function setPath(file) {
  cache = { file: String(file || ''), mtime: 0, cookies: [] };
}

function currentFile() { return cache.file || ''; }

function ensureFresh() {
  if (!cache.file) return;
  let st;
  try { st = fs.statSync(cache.file); } catch { cache.cookies = []; cache.mtime = 0; return; }
  if (st.mtimeMs === cache.mtime) return;
  try {
    cache.cookies = parseNetscape(fs.readFileSync(cache.file, 'utf8'));
    cache.mtime = st.mtimeMs;
  } catch {
    cache.cookies = [];
    cache.mtime = 0;
  }
}

function domainMatch(host, cookie) {
  const d = cookie.domain.replace(/^\./, '');
  if (host === d) return true;
  // Netscape 的 flag 字段表示是否包含子域；导出工具通常对 .example.com 置 TRUE
  if (cookie.includeSubdomains || cookie.domain.startsWith('.')) return host.endsWith('.' + d);
  return false;
}

/** 为某个 URL 生成 Cookie 请求头；没有可用 cookie 时返回空字符串。 */
function cookieHeaderFor(url) {
  ensureFresh();
  if (!cache.cookies.length) return '';
  let u;
  try { u = new URL(url); } catch { return ''; }
  const host = u.hostname.toLowerCase();
  const now = Math.floor(Date.now() / 1000);
  const hits = cache.cookies.filter(c => {
    if (c.expires > 0 && c.expires < now) return false;
    if (c.secure && u.protocol !== 'https:') return false;
    if (!domainMatch(host, c)) return false;
    if (!u.pathname.startsWith(c.path)) return false;
    return true;
  });
  return hits.map(c => `${c.name}=${c.value}`).join('; ');
}

/**
 * 给请求头补上 Cookie（已有 Cookie 头则不覆盖 —— 显式传入优先）。
 * 返回新对象，避免调用方共享引用被意外修改。
 */
function withCookies(url, headers = {}) {
  if (headers.cookie || headers.Cookie) return headers;
  const c = cookieHeaderFor(url);
  return c ? { ...headers, cookie: c } : headers;
}

/** 供 yt-dlp --cookies 使用：文件存在才返回路径 */
function existingFile() {
  if (!cache.file) return null;
  try { return fs.statSync(cache.file).isFile() ? cache.file : null; } catch { return null; }
}

/**
 * 设置页用的状态摘要。
 * 只给「文件是否存在 / 多少条 / 过期几条 / 最近一次过期时间」——
 * 用户最常踩的坑是「导出的 cookies.txt 放错路径」和「cookie 早就过期」，
 * 这两种情况表现为「登录态没生效」，没有这行提示只能靠猜。
 */
function describe() {
  const file = cache.file || '';
  if (!file) return { path: '', exists: false, total: 0, valid: 0, expired: 0, nearestExpiry: 0 };
  let exists = false;
  try { exists = fs.statSync(file).isFile(); } catch { /* 未选择或已删除 */ }
  if (!exists) return { path: file, exists: false, total: 0, valid: 0, expired: 0, nearestExpiry: 0 };
  ensureFresh();
  const now = Math.floor(Date.now() / 1000);
  let valid = 0;
  let expired = 0;
  let nearestExpiry = 0;
  for (const c of cache.cookies) {
    if (c.expires > 0 && c.expires < now) { expired++; continue; }
    valid++;
    // 0 表示会话 cookie（浏览器关闭即失效），不参与「最近过期」计算
    if (c.expires > 0 && (!nearestExpiry || c.expires < nearestExpiry)) nearestExpiry = c.expires;
  }
  return { path: file, exists: true, total: cache.cookies.length, valid, expired, nearestExpiry };
}

module.exports = { setPath, currentFile, cookieHeaderFor, withCookies, existingFile, describe, parseNetscape };
