// 精简包构建配置：不内嵌 bin/（yt-dlp + ffmpeg + aria2 合计约 100MB）。
// 用到视频站点解析 / HLS 合并 / BT 的用户，在设置页按需下载到用户数据目录即可。
//
// 用法: electron-builder --config build/electron-builder-lite.js
// （npm run dist:lite 已封装）
const pkg = require('../package.json');

module.exports = {
  ...pkg.build,
  extraResources: []
};
