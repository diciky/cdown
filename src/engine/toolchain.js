// CDown - 工具链（yt-dlp / ffmpeg / aria2）探测与按需下载
//
// 体积问题的根源：ffmpeg 43MB + yt-dlp 35MB + aria2 11MB 全量随包分发，
// 而只用 HTTP 直链的用户一个都用不到。
// 这里把「用户数据目录下的 bin/」作为可写落点：
//   - 打包后 resources/bin 只读，不能往里写；
//   - 用户按需下载的二进制放 DATA_DIR/bin，优先级高于随包版本，
//     这样既能做精简包，也能让用户自行升级 yt-dlp 而不等发版。
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const IS_WIN = process.platform === 'win32';
const EXE = IS_WIN ? '.exe' : '';

function dataBinDir() {
  return path.join(require('./config').DATA_DIR, 'bin');
}

// 查找顺序：配置里的显式路径 → 用户数据目录 → 项目 bin → 打包 resources/bin
function candidates(name) {
  const list = [];
  const cfg = require('./config').load();
  const key = { ytdlp: 'ytdlpBin', ffmpeg: 'ffmpegBin', aria2: 'aria2Bin' }[name];
  if (key && cfg[key]) list.push(cfg[key]);
  list.push(path.join(dataBinDir(), name === 'ytdlp' ? 'yt-dlp' + EXE : name + EXE));
  list.push(path.join(__dirname, '..', '..', 'bin', name === 'ytdlp' ? 'yt-dlp' + EXE : name + EXE));
  if (process.resourcesPath) {
    list.push(path.join(process.resourcesPath, 'bin', name === 'ytdlp' ? 'yt-dlp' + EXE : name + EXE));
  }
  if (name === 'aria2') {
    // aria2 是目录形态（可执行文件 + 私有动态库），两种布局都试
    list.push(path.join(dataBinDir(), 'aria2', 'aria2c' + EXE));
    list.push(path.join(__dirname, '..', '..', 'bin', 'aria2', 'aria2c' + EXE));
    if (process.resourcesPath) list.push(path.join(process.resourcesPath, 'bin', 'aria2', 'aria2c' + EXE));
  }
  return list;
}

function find(name) {
  for (const p of candidates(name)) {
    try { if (p && fs.existsSync(p)) return p; } catch { /* 忽略 */ }
  }
  return null;
}

function status() {
  const out = {};
  for (const name of ['ytdlp', 'ffmpeg', 'aria2']) {
    const p = find(name);
    out[name] = { ok: !!p, path: p || null };
  }
  return out;
}

// 各平台 yt-dlp 单文件资产（PyInstaller onefile，解压即用，不需要归档工具）
function ytdlpUrl() {
  if (IS_WIN) return 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
  if (process.platform === 'darwin') return 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos';
  return 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux';
}

// 下载到用户数据目录。onProgress(已下载, 总大小) 由界面显示进度。
// 先写 .part 再改名：下载中断不会留下一个「看起来存在但跑不起来」的二进制。
async function downloadYtDlp(onProgress) {
  const dir = dataBinDir();
  await fsp.mkdir(dir, { recursive: true });
  const dest = path.join(dir, 'yt-dlp' + EXE);
  const tmp = dest + '.part';
  const resp = await fetch(ytdlpUrl(), { redirect: 'follow' });
  if (!resp.ok) throw new Error(`下载 yt-dlp 失败：HTTP ${resp.status}`);
  const total = Number(resp.headers.get('content-length')) || 0;
  const chunks = [];
  let got = 0;
  for await (const chunk of resp.body) {
    chunks.push(chunk);
    got += chunk.length;
    if (onProgress) onProgress(got, total);
  }
  const buf = Buffer.concat(chunks);
  // 正常体积 25–40MB；明显过小说明拿到的是错误页而不是二进制
  if (buf.length < 5 * 1024 * 1024) throw new Error(`yt-dlp 文件异常（${buf.length} 字节），下载源可能被拦截`);
  await fsp.writeFile(tmp, buf);
  if (!IS_WIN) await fsp.chmod(tmp, 0o755);
  await fsp.rename(tmp, dest);
  return dest;
}

module.exports = { find, status, downloadYtDlp, dataBinDir, ytdlpUrl };
