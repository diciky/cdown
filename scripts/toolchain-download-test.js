// 工具链按需下载的真实验证（需要网络，约 45–80MB）
//
// 单测只能校验「下载地址拼得对不对」，这里真的下载一次并执行 --version，
// 确认「设置页点一下就能用」这条路径是通的。
// 用法: npm run test:toolchain   （或 node scripts/toolchain-download-test.js [ytdlp|ffmpeg]）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const target = process.argv[2] === 'ytdlp' ? 'ytdlp' : 'ffmpeg';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cdown-tool-'));
process.env.TDM_DATA_DIR = tmp;

const toolchain = require('../src/engine/toolchain');

(async () => {
  console.log(`数据目录: ${tmp}`);
  console.log(`下载源: ${target === 'ffmpeg' ? toolchain.ffmpegUrl() : toolchain.ytdlpUrl()}\n`);

  let lastPct = -1;
  const t0 = Date.now();
  const fn = target === 'ffmpeg' ? toolchain.downloadFfmpeg : toolchain.downloadYtDlp;
  const bin = await fn((got, total) => {
    if (!total) return;
    const pct = Math.floor((got / total) * 100);
    if (pct >= lastPct + 20) { lastPct = pct; process.stdout.write(`  ${pct}% `); }
  });
  const cost = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n落盘: ${bin}  (${(fs.statSync(bin).size / 1048576).toFixed(1)}MB, ${cost}s)`);

  let ok = true, fail = 0;
  const check = (name, cond, extra = '') => {
    if (cond) { console.log(`  ✅ ${name}`); ok = ok && true; }
    else { console.log(`  ❌ ${name}${extra ? `\n     ${extra}` : ''}`); fail++; }
  };
  check('下载到用户数据目录 bin/（不是只读的安装目录）', bin.startsWith(path.join(tmp, 'bin')));
  check('文件可执行', (() => { try { fs.accessSync(bin, fs.constants.X_OK); return true; } catch { return false; } })());
  check('工具链探测能重新找到它', require('../src/engine/toolchain').find(target) === bin);

  let ver = '';
  try { ver = execFileSync(bin, ['-version'], { encoding: 'utf8', timeout: 20000 }).split('\n')[0]; } catch { /* ffmpeg 用 -version */ }
  check('可执行文件能真正运行', !!ver.trim(), '执行失败');
  if (ver) console.log(`     版本: ${ver.trim()}`);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${fail === 0 ? '✅ 通过' : '❌ 有失败'}`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error('异常:', e.message); process.exit(1); });
