// CDown 0.6.0 新增能力回归测试（无网络、无 Electron）
//   1) 定时下载：HH:MM 解析与到点动作判定
//   2) 失败重试次数：配置生效（含 0 = 不重试）
//   3) Cookie 状态摘要：文件缺失 / 过期条数 / 最近过期时间
//   4) 工具链下载源：按平台给出正确的可执行文件地址
// 用法: node scripts/engine-060-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

// 隔离数据目录：避免测试写脏真实 config.json / tasks.json
process.env.TDM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cdown-060-'));

const schedule = require('../src/engine/schedule');
const config = require('../src/engine/config');
const cookies = require('../src/engine/cookies');
const toolchain = require('../src/engine/toolchain');
const { HttpDownloader } = require('../src/engine/downloader');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}\n     ${e.message}`); fail++; }
}
const at = (h, m) => new Date(2026, 0, 1, h, m, 0);

console.log('\n▶ 1. 定时下载');
t('HH:MM 解析', () => {
  assert.strictEqual(schedule.parseHHMM('02:30'), 150);
  assert.strictEqual(schedule.parseHHMM('0:05'), 5);
  assert.strictEqual(schedule.parseHHMM('23:59'), 1439);
  assert.strictEqual(schedule.parseHHMM('24:00'), null);
  assert.strictEqual(schedule.parseHHMM('2:5'), null, '单数字分钟应判为非法');
  assert.strictEqual(schedule.parseHHMM(''), null);
  assert.strictEqual(schedule.parseHHMM(undefined), null);
});
t('命中开始时间', () => {
  assert.strictEqual(schedule.actionAt(at(2, 30), { start: '02:30', stop: '07:00' }), 'start');
});
t('命中暂停时间', () => {
  assert.strictEqual(schedule.actionAt(at(7, 0), { start: '02:30', stop: '07:00' }), 'stop');
});
t('非触发分钟不动作', () => {
  assert.strictEqual(schedule.actionAt(at(3, 15), { start: '02:30', stop: '07:00' }), null);
});
t('留空 = 不启用', () => {
  assert.strictEqual(schedule.actionAt(at(2, 30), {}), null);
  assert.strictEqual(schedule.actionAt(at(2, 30), { start: '', stop: '' }), null);
});
t('开始与暂停填同一分钟时以开始优先', () => {
  assert.strictEqual(schedule.actionAt(at(9, 0), { start: '09:00', stop: '09:00' }), 'start');
});
t('非法输入不误触发', () => {
  assert.strictEqual(schedule.actionAt(at(9, 0), { start: '9:0', stop: '25:00' }), null);
});
t('normalize 规范化', () => {
  assert.strictEqual(schedule.normalize('2:05'), '02:05');
  assert.strictEqual(schedule.normalize('bad'), '');
});

console.log('\n▶ 2. 失败重试次数');
t('默认 8 次', () => {
  assert.strictEqual(config.DEFAULTS.maxRetries, 8);
});
t('下载器读取配置', () => {
  config.save({ maxRetries: 3 });
  const d = new HttpDownloader({ id: 1, url: 'https://example.com/f.bin', filePath: path.join(process.env.TDM_DATA_DIR, 'f.bin') });
  assert.strictEqual(d.maxRetries, 3);
});
t('0 = 不重试', () => {
  config.save({ maxRetries: 0 });
  const d = new HttpDownloader({ id: 2, url: 'https://example.com/f.bin', filePath: path.join(process.env.TDM_DATA_DIR, 'g.bin') });
  assert.strictEqual(d.maxRetries, 0);
});
t('越界值被夹紧到 0-50', () => {
  config.save({ maxRetries: 999 });
  const d = new HttpDownloader({ id: 3, url: 'https://example.com/f.bin', filePath: path.join(process.env.TDM_DATA_DIR, 'h.bin') });
  assert.strictEqual(d.maxRetries, 50);
  config.save({ maxRetries: 8 });
});

console.log('\n▶ 3. Cookie 状态摘要');
const cookieFile = path.join(os.tmpdir(), 'cdown-cookies-060.txt');
fs.writeFileSync(cookieFile, [
  '# Netscape HTTP Cookie File',
  '.bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tabc123',
  `.example.com\tTRUE\t/\tFALSE\t${Math.floor(Date.now() / 1000) + 86400}\tALIVE\tv1`,
  'old.example.org\tFALSE\t/\tFALSE\t1000\tGONE\tx'
].join('\n'), 'utf8');

t('未配置时为空状态', () => {
  cookies.setPath('');
  const s = cookies.describe();
  assert.strictEqual(s.exists, false);
  assert.strictEqual(s.total, 0);
});
t('文件不存在时明确报出来', () => {
  cookies.setPath(path.join(os.tmpdir(), 'cdown-not-exist-cookies.txt'));
  const s = cookies.describe();
  assert.strictEqual(s.exists, false);
  assert.strictEqual(s.path.endsWith('cdown-not-exist-cookies.txt'), true);
});
t('统计总数 / 可用 / 已过期', () => {
  cookies.setPath(cookieFile);
  const s = cookies.describe();
  assert.strictEqual(s.exists, true);
  assert.strictEqual(s.total, 3);
  assert.strictEqual(s.expired, 1);
  assert.strictEqual(s.valid, 2, '会话 cookie 应算作可用');
});
t('给出最近一条过期时间', () => {
  const s = cookies.describe();
  assert.ok(s.nearestExpiry > Math.floor(Date.now() / 1000), '未来过期时间应为正');
});

console.log('\n▶ 4. 工具链下载源');
t('yt-dlp 地址按平台区分', () => {
  const u = toolchain.ytdlpUrl();
  if (process.platform === 'win32') assert.ok(u.endsWith('yt-dlp.exe'));
  else if (process.platform === 'darwin') assert.ok(u.endsWith('yt-dlp_macos'));
  else assert.ok(u.endsWith('yt-dlp_linux'));
});
t('ffmpeg 单文件地址与当前平台架构匹配', () => {
  const u = toolchain.ffmpegUrl();
  assert.ok(/^https:\/\/github\.com\/.+\/ffmpeg-(win32|darwin|linux)-[a-z0-9]+$/.test(u), `地址异常：${u}`);
  if (process.platform === 'darwin') assert.ok(/ffmpeg-darwin-(arm64|x64)$/.test(u));
  if (process.platform === 'win32') assert.ok(/ffmpeg-win32-x64$/.test(u));
});
t('提供按需下载入口', () => {
  assert.strictEqual(typeof toolchain.downloadFfmpeg, 'function');
  assert.strictEqual(typeof toolchain.downloadYtDlp, 'function');
});

fs.unlinkSync(cookieFile);
fs.rmSync(process.env.TDM_DATA_DIR, { recursive: true, force: true });

console.log(`\n${'='.repeat(50)}`);
console.log(`${fail === 0 ? '✅ 全部通过' : `❌ ${fail} 个失败`}（通过 ${pass}）`);
process.exit(fail === 0 ? 0 : 1);
