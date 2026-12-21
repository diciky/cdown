// CDown 0.5.0 新增能力回归测试（无网络、无 Electron）
//   1) HLS AES-128：播放列表密钥解析 + 分片解密正确性
//   2) Cookie 导入：域名/子域/路径/secure/过期 的匹配规则
//   3) 全局限速器：配额生效且等待时间有界
// 用法: node scripts/engine-050-test.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const { parseM3u8, decryptAes128 } = require('../src/engine/m3u8');
const cookies = require('../src/engine/cookies');
const limiter = require('../src/engine/limiter');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}\n     ${e.message}`); fail++; }
}
async function ta(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}\n     ${e.message}`); fail++; }
}

(async () => {
  console.log('\n▶ 1. HLS AES-128');

  t('解析 #EXT-X-KEY / #EXT-X-MAP / 媒体序号', () => {
    const pl = [
      '#EXTM3U',
      '#EXT-X-MEDIA-SEQUENCE:7',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000009',
      '#EXTINF:4,',
      'seg1.ts',
      '#EXT-X-KEY:METHOD=NONE',
      '#EXTINF:4,',
      'https://cdn.example.com/seg2.ts'
    ].join('\n');
    const r = parseM3u8(pl, 'https://v.example.com/hls/index.m3u8');
    assert.strictEqual(r.segments.length, 2);
    assert.strictEqual(r.mediaSeq, 7);
    assert.strictEqual(r.initSeg, 'https://v.example.com/hls/init.mp4');
    assert.strictEqual(r.keys[0].uri, 'https://v.example.com/hls/key.bin');
    assert.strictEqual(r.keys[0].method, 'AES-128');
    assert.strictEqual(r.keys[0].iv, '0x00000000000000000000000000000009');
    assert.strictEqual(r.keys[1], null, 'METHOD=NONE 之后的段应无密钥');
    assert.strictEqual(r.method, 'AES-128');
  });

  ta('解密结果与原文一致（显式 IV）', async () => {
    const key = crypto.randomBytes(16);
    const ivHex = '0x' + '11'.repeat(16);
    const plain = Buffer.from('CDown AES-128 regression payload '.repeat(40));
    const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.from('11'.repeat(16), 'hex'));
    const enc = Buffer.concat([c.update(plain), c.final()]);
    const out = decryptAes128(enc, key, ivHex, 0);
    assert.ok(out.equals(plain), '解密内容不一致');
  });

  ta('解密结果与原文一致（缺省 IV 用媒体序号）', async () => {
    const key = crypto.randomBytes(16);
    const seq = 42;
    const iv = Buffer.alloc(16);
    iv.writeBigUInt64BE(BigInt(seq), 8);
    const plain = Buffer.from('sequence-iv segment');
    const c = crypto.createCipheriv('aes-128-cbc', key, iv);
    const enc = Buffer.concat([c.update(plain), c.final()]);
    assert.ok(decryptAes128(enc, key, null, seq).equals(plain));
  });

  console.log('\n▶ 2. Cookie 导入');

  const cookieFile = path.join(os.tmpdir(), 'cdown-cookies-test.txt');
  fs.writeFileSync(cookieFile, [
    '# Netscape HTTP Cookie File',
    '.bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tabc123',
    '.example.com\tTRUE\t/\tFALSE\t0\tPLAIN\tv1',
    'expired-only.example.org\tFALSE\t/\tFALSE\t1000\tOLD\tgone',
    'api.example.org\tFALSE\t/api\tFALSE\t0\tSCOPED\ts1'
  ].join('\n'), 'utf8');
  cookies.setPath(cookieFile);

  t('按域匹配主域 cookie', () => {
    assert.ok(cookies.cookieHeaderFor('https://www.bilibili.com/video/x').includes('SESSDATA=abc123'));
  });
  t('secure cookie 不发给 http', () => {
    assert.strictEqual(cookies.cookieHeaderFor('http://www.bilibili.com/video/x'), '');
  });
  t('无关域名不带 cookie', () => {
    assert.strictEqual(cookies.cookieHeaderFor('https://other.com/'), '');
  });
  t('过期 cookie 被忽略', () => {
    assert.strictEqual(cookies.cookieHeaderFor('https://expired-only.example.org/'), '');
  });
  t('路径限定生效', () => {
    assert.ok(cookies.cookieHeaderFor('https://api.example.org/api/x').includes('SCOPED=s1'));
    assert.ok(!cookies.cookieHeaderFor('https://api.example.org/web/x').includes('SCOPED=s1'));
  });
  t('withCookies 不覆盖显式 Cookie', () => {
    const h = cookies.withCookies('https://www.bilibili.com/', { cookie: 'EXPLICIT=1' });
    assert.strictEqual(h.cookie, 'EXPLICIT=1');
  });

  console.log('\n▶ 3. 全局限速');

  await ta('限速后取令牌耗时符合配额', async () => {
    limiter.setLimitKBps(100); // 100 KB/s
    const t0 = Date.now();
    // 5 × 50KB = 250KB，桶初始只有 100KB，至少要等约 1.5s
    for (let i = 0; i < 5; i++) await limiter.take(50 * 1024);
    const dt = Date.now() - t0;
    assert.ok(dt >= 1000, `等待过短：${dt}ms，限速未生效`);
    assert.ok(dt <= 6000, `等待过长：${dt}ms，限速实现可能有死等`);
  });

  await ta('取消限速后立即放行', async () => {
    limiter.setLimitKBps(0);
    const t0 = Date.now();
    await limiter.take(10 * 1024 * 1024);
    assert.ok(Date.now() - t0 < 100, '不限速时不应等待');
  });

  fs.unlinkSync(cookieFile);

  console.log(`\n${'='.repeat(50)}`);
  console.log(`${fail === 0 ? '✅ 全部通过' : `❌ ${fail} 个失败`}（通过 ${pass}）`);
  process.exit(fail === 0 ? 0 : 1);
})();
