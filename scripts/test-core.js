// CI 用的核心测试集：只跑「无外网、无 GUI、无 Electron」的套件。
// 全量 npm test 还包含抖音联网、界面截图、BT 端到端 —— 那些在 CI 上必然不稳定，
// 放到本地手动跑，避免把「网络抖动」误报成代码回归。
const { spawnSync } = require('child_process');
const path = require('path');

const SUITES = [
  ['引擎回归（HTTP Range / 无 Content-Length / HLS 失败处理）', 'mac-regression.js'],
  ['打开所在文件夹与文件命名', 'reveal-naming-test.js'],
  ['0.5.0 新增能力（AES-128 / Cookie / 限速）', 'engine-050-test.js'],
  ['0.6.0 新增能力（定时下载 / 重试次数 / Cookie 状态 / 工具链源）', 'engine-060-test.js'],
  ['扩展版本握手（cmpVersion 比较方向）', 'extension-version-test.js']
];

let failed = 0;
const results = [];
for (const [label, file] of SUITES) {
  console.log(`\n${'='.repeat(66)}\n▶ ${label}\n  ${file}\n${'='.repeat(66)}`);
  const r = spawnSync(process.execPath, [path.join(__dirname, file)], { stdio: 'inherit', env: process.env });
  const ok = r.status === 0;
  if (!ok) failed++;
  results.push([ok, label, r.status]);
}

console.log(`\n${'='.repeat(66)}\n汇总\n${'='.repeat(66)}`);
for (const [ok, label, code] of results) {
  console.log(`  ${ok ? '✅' : '❌'} ${label}${ok ? '' : `  (退出码 ${code})`}`);
}
console.log(`\n${failed === 0 ? '✅ 核心测试全部通过' : `❌ ${failed} 个套件失败`}`);
process.exit(failed === 0 ? 0 : 1);
