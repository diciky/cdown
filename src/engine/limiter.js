// CDown - 全局限速器
// 令牌桶，所有下载器（HTTP / HLS / 分片）共享同一条配额：
// 用户要的是「整个软件别把带宽打满」，而不是「每个任务各自限速 N KB/s」。
// 因此这里做成模块级单例，主进程改配置时 setLimit 一次即可全局生效。
//
// 实现上不追求精确的排队调度：拿到数据后按字节数向桶里取令牌，不够就等。
// 对下载器来说这足够平滑（分片并发后请求本身就有间隔），也不会因为
// 某个分片一次拿到 64KB 而把等待时间算错。

let limit = 0;          // 字节/秒，0 = 不限速
let tokens = 0;         // 当前桶内可用字节
let last = Date.now();  // 上次补充时间

function refill() {
  const now = Date.now();
  const elapsed = (now - last) / 1000;
  if (elapsed <= 0) return;
  last = now;
  tokens = Math.min(limit, tokens + elapsed * limit);
}

/**
 * 设置限速。
 * @param {number} kbps 每秒千字节；<=0 表示不限速
 */
function setLimitKBps(kbps) {
  const n = Number(kbps);
  limit = Number.isFinite(n) && n > 0 ? Math.round(n * 1024) : 0;
  // 桶容量 = 1 秒的配额：允许短时突发，避免小文件被拆成大量 10ms 等待
  tokens = limit;
  last = Date.now();
}

function getLimit() { return limit; }

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/**
 * 取 n 个字节的令牌（不够则等待）。
 * 单个分片可能比 1 秒配额还大（例如限速 10KB/s 却一次读到 64KB），
 * 这时把单次请求量按配额截断，保证等待时间有限、不会死等。
 */
async function take(n) {
  if (!limit || n <= 0) return;
  let need = Math.min(n, limit);
  while (need > 0) {
    refill();
    if (tokens >= need) { tokens -= need; return; }
    const deficit = need - tokens;
    const waitMs = Math.max(10, Math.min(1000, Math.ceil(deficit / limit * 1000)));
    await sleep(waitMs);
  }
}

module.exports = { setLimitKBps, getLimit, take };
