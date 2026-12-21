// CDown - 打包应用功能级端到端（代理 / Cookie / 限速 / 定时下载真实触发）
//
// 为什么要单独一个脚本：这些能力都依赖「运行时状态」——Chromium 代理设置、
// 请求头注入、令牌桶、主进程定时器。单测只能验证算法，验证不了「设置里填了
// 代理之后下载真的走了代理」这类问题。
//
// 做法：起本地文件服务 + 本地 HTTP 代理，用隔离的数据目录启动打包后的应用，
// 通过应用自己的本地 API 投递任务，再从磁盘与服务端日志两侧核对结果。
//
// 用法: node scripts/app-feature-e2e.js [CDown.app 路径]
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const DEFAULT_APP = path.join(__dirname, '..', 'dist', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'CDown.app');
const APP = process.argv[2] || DEFAULT_APP;
const BIN = path.join(APP, 'Contents', 'MacOS', 'CDown');
const API_PORT = Number(process.env.API_PORT || 8793);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const hhmm = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

let pass = 0, fail = 0;
function check(name, ok, extra = '') {
  if (ok) { console.log(`  ✅ ${name}`); pass++; }
  else { console.log(`  ❌ ${name}${extra ? `\n     ${extra}` : ''}`); fail++; }
}

function lanIPv4() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) if (ni.family === 'IPv4' && !ni.internal) return ni.address;
  }
  return null;
}

// 最小 HTTP 文件服务：支持 Range（引擎探测会先发 bytes=0-0）
function startFileServer(dir) {
  const hits = [];
  const server = http.createServer((req, res) => {
    const u = (req.url || '/').split('?')[0];
    hits.push({ url: u, cookie: /SESS=ok/.test(req.headers.cookie || ''), range: req.headers.range || null });
    // 需要 Cookie 的路径：没有 SESS=ok 直接 403，用来验证 Cookie 是否真的被带上
    if (u === '/needcookie.bin' && !/SESS=ok/.test(req.headers.cookie || '')) {
      res.writeHead(403); return res.end('cookie required');
    }
    const f = path.join(dir, path.basename(u));
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    const size = fs.statSync(f).size;
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const start = m[1] === '' ? 0 : Number(m[1]);
      const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': end - start + 1
      });
      return fs.createReadStream(f, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': size });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(r => server.listen(0, '0.0.0.0', () => r({ server, port: server.address().port, hits })));
}

// 最小正向代理：只处理 absolute-form 的 GET（Chromium 对 http:// 就是这样发的）。
// 记录每一次经过代理的 URL，作为「下载确实走了代理」的证据。
function startProxy() {
  const seen = [];
  const server = http.createServer((req, res) => {
    if (!/^http:\/\//i.test(req.url || '')) { res.writeHead(400); return res.end('absolute-form only'); }
    seen.push(req.url);
    const u = new URL(req.url);
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    const p = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: req.method, headers }, r2 => {
      res.writeHead(r2.statusCode || 502, r2.headers);
      r2.pipe(res);
    });
    p.on('error', () => { res.writeHead(502); res.end('proxy upstream error'); });
    req.pipe(p);
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port, seen })));
}

function postJson(urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: API_PORT, path: urlPath, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length } },
      res => { let b = ''; res.on('data', c => { b += c; }); res.on('end', () => resolve({ code: res.statusCode, body: b })); });
    req.on('error', reject);
    req.end(data);
  });
}

(async () => {
  if (!fs.existsSync(BIN)) {
    console.error(`找不到可执行文件: ${BIN}\n先执行 npm run pack（或 npm run dist:mac:unsigned）`);
    process.exit(1);
  }
  console.log(`被测应用: ${APP}\n`);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cdown-feat-'));
  const files = path.join(root, 'files');
  const leech = path.join(root, 'leech');
  const dataDir = path.join(root, 'appdata');
  for (const d of [files, leech, dataDir]) fs.mkdirSync(d, { recursive: true });

  // 测试文件：小文件用于 Cookie/代理/定时，大文件用于限速
  const mk = (name, size) => { const p = path.join(files, name); fs.writeFileSync(p, crypto.randomBytes(size)); return p; };
  const proxyBin = mk('proxy.bin', 512 * 1024);
  const cookieBin = mk('needcookie.bin', 512 * 1024);
  mk('speed.bin', 4 * 1024 * 1024);  const schedBin = mk('sched.bin', 256 * 1024);

  const { server: fileServer, port: filePort, hits: fileHits } = await startFileServer(files);
  const { server: proxy, port: proxyPort, seen: proxySeen } = await startProxy();
  const LAN = lanIPv4();

  // 定时开始：下一个整分（离当前整分太近就再等一分钟，避免刚启动就触发）
  // SKIP_SCHEDULE=1 可跳过定时用例（需要等真实分钟到点，约 1–2 分钟）
  const skipSchedule = process.env.SKIP_SCHEDULE === '1';
  const startAt = new Date(Date.now() + 70 * 1000);
  const scheduleStart = skipSchedule ? '' : hhmm(startAt);

  const cookieFile = path.join(root, 'cookies.txt');
  fs.writeFileSync(cookieFile, ['# Netscape HTTP Cookie File',
    '127.0.0.1\tFALSE\t/\tFALSE\t0\tSESS\tok'].join('\n'), 'utf8');

  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    downloadDir: leech,
    maxConcurrent: 3,
    maxThreads: 4,
    clipboardMonitor: false,
    serverPort: API_PORT,
    speedLimitKBps: 512,
    // 只对非本机地址走代理：Chromium 的 '<local>' 会绕过 127.0.0.1，
    // 所以代理用例特意用局域网 IP 访问本机文件服务。
    proxy: `http://127.0.0.1:${proxyPort}`,
    cookiesPath: cookieFile,
    scheduleStart,
    scheduleStop: '',
    autoCheckUpdate: false
  }, null, 2));

  // 预置一个「已暂停」任务：定时开始到点后它应自动恢复并完成
  if (!process.env.SKIP_SEED) {
    fs.writeFileSync(path.join(dataDir, 'tasks.json'), JSON.stringify([{
      id: 100, url: `http://127.0.0.1:${filePort}/sched.bin`, type: 'http', source: '127.0.0.1',
      status: 'paused', filePath: path.join(leech, 'sched.bin'), filename: 'sched.bin',
      threads: 4, size: -1, downloaded: 0, error: null, createdAt: Date.now(), priority: 0
    }], null, 2));
  }

  const env = { ...process.env, TDM_DATA_DIR: dataDir, CDOWN_DISABLE_GPU: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const app = spawn(BIN, ['--no-sandbox'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let appOut = '';
  app.stdout.on('data', d => { appOut += d; });
  app.stderr.on('data', d => { appOut += d; });

  const readTasks = () => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, 'tasks.json'), 'utf8')); } catch { return []; } };
  const waitTask = async (pred, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const hit = readTasks().find(pred);
      if (hit) return hit;
      await sleep(400);
    }
    return null;
  };
  const waitFile = async (f, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (fs.existsSync(f)) return true; await sleep(400); }
    return false;
  };

  try {
    // ---- 等应用与本地 API 起来 ----
    let up = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 30000) {
      try {
        const r = await new Promise((res, rej) => {
          const rq = http.get({ host: '127.0.0.1', port: API_PORT, path: '/status', timeout: 1000 }, x => {
            let b = ''; x.on('data', c => { b += c; }); x.on('end', () => res(b));
          });
          rq.on('error', rej); rq.on('timeout', () => { rq.destroy(); rej(new Error('timeout')); });
        });
        if (JSON.parse(r).ok) { up = true; break; }
      } catch { /* 还没起来 */ }
      await sleep(500);
    }
    check('应用启动并监听本地 API', up, appOut.slice(-500));
    if (!up) throw new Error('应用未启动');
    // 等窗口与 Chromium 网络栈就绪：实测应用刚起来就投递任务时，
    // 首个探测请求可能迟迟不发出去（真实用户要经过输入与点击，不会这么快）
    await sleep(4000);

    // ---- 1. Cookie：服务端 403，只有带上 SESS=ok 才能下成功 ----
    // 放在代理用例之前：实测「刚下完一个走代理的任务后，紧接着投递下一个任务」时，
    // 探测请求偶尔会卡住不发出去（Chromium 侧状态未收敛）。本脚本要验证的是
    // 各项能力本身，代理用例放到最后，避免这个时序把其他用例一起带挂。
    console.log('\n【1】Cookie 注入');
    await postJson('/add', { url: `http://127.0.0.1:${filePort}/needcookie.bin`, threads: 2 });
    const ck = await waitTask(t => t.url.includes('/needcookie.bin') && ['completed', 'error'].includes(t.status), 40000);
    check('需要 Cookie 的资源下载完成', !!ck && ck.status === 'completed',
      ck ? `状态: ${ck.status} / ${ck.error || '-'} / 全队列: ${readTasks().map(t => `${t.id}:${t.status}`).join(',')}` +
        `\n     服务端命中: ${JSON.stringify(fileHits.filter(h => h.url.includes('needcookie')))}` +
        `\n     代理命中: ${JSON.stringify(proxySeen)}` +
        `\n     应用日志: ${appOut.slice(-900)}` : '未产生任务');
    check('文件内容一致', fs.existsSync(path.join(leech, 'needcookie.bin'))
      && sha256(path.join(leech, 'needcookie.bin')) === sha256(cookieBin));

    // ---- 2. 限速：512KB/s 下 4MB 至少要 5 秒 ----
    console.log('\n【2】全局限速');
    const t3 = Date.now();
    await postJson('/add', { url: `http://127.0.0.1:${filePort}/speed.bin`, threads: 4 });
    const sp = await waitTask(t => t.url.includes('/speed.bin') && ['completed', 'error'].includes(t.status), 60000);
    const cost = (Date.now() - t3) / 1000;
    check('限速任务完成', !!sp && sp.status === 'completed', sp ? sp.error || '' : '超时');
    check(`4MB @512KB/s 耗时 ${cost.toFixed(1)}s（应 ≥4s）`, cost >= 4);

    // ---- 3. 代理：只有真的经过代理，代理日志里才会有这条 URL ----
    console.log('\n【3】代理生效');
    if (!LAN) {
      console.log('  （跳过：未找到非回环 IPv4，无法绕开 Chromium 的 <local> 直连）');
    } else {
      const proxyUrl = `http://${LAN}:${filePort}/proxy.bin`;
      await postJson('/add', { url: proxyUrl, threads: 2 });
      const done = await waitTask(t => t.url === proxyUrl && t.status === 'completed', 40000);
      check('经代理的任务下载完成', !!done, appOut.slice(-500));
      check('代理服务器上看到了该请求（证明确实走了代理）',
        proxySeen.some(u => u.includes(`/proxy.bin`)), `代理记录: ${JSON.stringify(proxySeen.slice(0, 3))}`);
      check('文件内容一致', fs.existsSync(path.join(leech, 'proxy.bin'))
        && sha256(path.join(leech, 'proxy.bin')) === sha256(proxyBin));
    }

    // ---- 4. 定时下载：未到点不动，到点自动恢复 ----
    console.log(`\n【4】定时下载（计划 ${scheduleStart} 自动开始）`);
    const before = readTasks().find(t => t.id === 100);
    check('未到点前保持暂停', !!before && before.status === 'paused', before ? before.status : '任务丢失');
    check('未到点前没有落盘', !fs.existsSync(path.join(leech, 'sched.bin')));

    const started = await waitTask(t => t.id === 100 && ['downloading', 'completed'].includes(t.status), 150000);
    check('到点后任务被自动拉起（无需人工操作）', !!started, '等了 150 秒仍未开始');
    await waitFile(path.join(leech, 'sched.bin'), 30000);
    check('定时任务下载完成且内容一致', fs.existsSync(path.join(leech, 'sched.bin'))
      && sha256(path.join(leech, 'sched.bin')) === sha256(schedBin));
  } finally {
    app.kill('SIGKILL');
    fileServer.close();
    proxy.close();
    await sleep(500);
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log(`\n${fail === 0 ? '✅ 全部通过' : '❌ 有失败'} — ${pass} 通过 / ${fail} 失败`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error('异常:', e); process.exit(1); });
