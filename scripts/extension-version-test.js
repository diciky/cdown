// 扩展版本握手：popup 里的版本比较逻辑（无浏览器依赖，直接从源码取函数）
//
// 为什么要测：这段逻辑决定「提示用户升级扩展还是升级内核」，
// 比较写反了会给完全相反的建议。逻辑本身很纯，没必要开 Chrome 才能验证。
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'popup.js'), 'utf8');
const m = src.match(/function cmpVersion\([\s\S]*?\n}/);
if (!m) { console.error('❌ 没能从 popup.js 里找到 cmpVersion'); process.exit(1); }
const cmpVersion = new Function(`${m[0]}; return cmpVersion;`)();

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}\n     ${e.message}`); fail++; }
};

t('同一版本返回 0', () => {
  assert.strictEqual(cmpVersion('0.6.2', '0.6.2'), 0);
  assert.strictEqual(cmpVersion('0.6', '0.6.0'), 0, '缺省段按 0 处理');
});
t('内核更新时提示更新扩展（内核 > 扩展）', () => {
  assert.strictEqual(cmpVersion('0.6.2', '0.6.1'), 1);
  assert.strictEqual(cmpVersion('0.7.0', '0.6.9'), 1);
});
t('扩展更新时提示更新内核（扩展 > 内核）', () => {
  assert.strictEqual(cmpVersion('0.6.1', '0.6.2'), -1);
});
t('非法/空版本不抛错', () => {
  assert.strictEqual(cmpVersion('', ''), 0);
  assert.strictEqual(cmpVersion(undefined, '0.6.2'), -1);
  assert.strictEqual(cmpVersion('0.6.2', undefined), 1);
});

console.log(`\n${fail === 0 ? '✅ 全部通过' : `❌ ${fail} 个失败`}（通过 ${pass}）`);
process.exit(fail === 0 ? 0 : 1);
