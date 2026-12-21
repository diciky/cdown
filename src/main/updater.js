// CDown - 更新检查
//
// 为什么不用 electron-updater：
//   macOS 版目前是 ad-hoc 签名（没有 Developer ID 证书），electron-updater 的
//   quitAndInstall 会被 Gatekeeper 直接拒绝 —— 接上去只会得到「检查到了、装不上」。
//   而 GitHub Releases API 方案在三个平台都成立：发现新版本 → 打开下载页/安装包，
//   用户手动覆盖安装，代价只是多一次点击，换来的是「不会静默失败」。
//   真正拿到 Developer ID 证书并公证后，可以再切到 electron-updater 做全自动更新。
//
// 另一个好处：零运行时依赖。主程序 package.json 的 dependencies 一直是空的，
// 装一个 3MB 的自动更新框架只为一个 HTTP 请求并不划算。

const UA = 'CDown-Updater/1.0';

function parseVer(v) {
  return String(v || '').replace(/^v/i, '').split(/[.+-]/).map(n => parseInt(n, 10) || 0);
}

/** 语义化版本比较：a>b 返回 1，a<b 返回 -1，相等 0 */
function compareVer(a, b) {
  const A = parseVer(a), B = parseVer(b);
  const len = Math.max(A.length, B.length);
  for (let i = 0; i < len; i++) {
    const x = A[i] || 0, y = B[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

const RELEASES_API = 'https://api.github.com/repos/diciky/cdown/releases/latest';

/**
 * 查询最新正式版（不含 draft / prerelease）。
 * @returns {Promise<{ok:boolean,current:string,latest:string,hasUpdate:boolean,url:string,notes:string,assets:Array,error?:string}>}
 */
async function checkForUpdate(current, { timeoutMs = 8000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(RELEASES_API, {
      signal: ctrl.signal,
      headers: { 'user-agent': UA, accept: 'application/vnd.github+json' }
    });
    if (!resp.ok) {
      // 403 多为匿名 API 限流；对用户来说只是「这次没查到」，不必报成一堆红字
      const hint = resp.status === 403 || resp.status === 429 ? '（GitHub 接口限流，稍后再试）' : '';
      throw new Error(`HTTP ${resp.status}${hint}`);
    }
    const rel = await resp.json();
    const latest = String(rel.tag_name || '').replace(/^v/i, '');
    if (!latest) throw new Error('发布信息里没有版本号');
    return {
      ok: true,
      current,
      latest,
      hasUpdate: compareVer(latest, current) > 0,
      url: rel.html_url || `https://github.com/diciky/cdown/releases/tag/v${latest}`,
      notes: String(rel.body || '').slice(0, 4000),
      publishedAt: rel.published_at || null,
      assets: (rel.assets || []).map(a => ({
        name: a.name, size: a.size, url: a.browser_download_url
      }))
    };
  } catch (e) {
    const msg = e.name === 'AbortError' ? '检查更新超时' : (e.message || String(e));
    return { ok: false, current, latest: '', hasUpdate: false, url: '', notes: '', assets: [], error: msg };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { checkForUpdate, compareVer };
