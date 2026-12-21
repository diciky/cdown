// 浏览器扩展版本与主程序对齐。
// Chrome 扩展的 version 只能是 1–4 段纯数字，所以取 package.json 的语义化版本前 3 段。
// CI 在打包扩展前会调用它，避免「扩展 1.0.0 配内核 0.5.0」这种看不出问题的错配。
const fs = require('fs');
const path = require('path');

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const version = String(pkg.version).split('-')[0].split('.').slice(0, 3).join('.');

const file = path.join(__dirname, '..', 'extension', 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
if (manifest.version !== version) {
  manifest.version = version;
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`[ext] manifest.json 版本 -> ${version}`);
} else {
  console.log(`[ext] manifest.json 已是 ${version}`);
}
