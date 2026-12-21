// CDown 助手 - 弹窗逻辑
const $ = s => document.querySelector(s);
let currentTab = null;

function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isErr ? ' err' : '');
  t.style.display = 'block';
  clearTimeout(t._tm);
  t._tm = setTimeout(() => (t.style.display = 'none'), 2200);
}

function renderList(items) {
  const ul = $('#media-list');
  $('#empty').style.display = items.length ? 'none' : 'block';
  ul.innerHTML = items.map(u => {
    const ext = (u.match(/\.(m3u8|mpd|mp4|m4s|ts|flv|webm|mkv|mp3|m4a|aac|flac|ogg|wav)/i) || [])[1] || 'media';
    const short = u.length > 76 ? u.slice(0, 76) + '…' : u;
    return `<li><span class="tag">${ext.toUpperCase()}</span><span class="u" title="${u.replace(/"/g, '&quot;')}">${short}</span><button data-url="${u.replace(/"/g, '&quot;')}">下载</button></li>`;
  }).join('');
  ul.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'send-url', url: b.dataset.url, source: '页面嗅探' }, r => {
      if (chrome.runtime.lastError) return toast(chrome.runtime.lastError.message, true);
      if (r && r.ok) toast('已发送到 CDown');
    });
  }));
}

async function loadMedia() {
  if (!currentTab) return;
  chrome.runtime.sendMessage({ type: 'get-tab-media', tabId: currentTab.id }, r => {
    if (chrome.runtime.lastError) return;
    renderList((r && r.media) || []);
  });
}

// 版本比较：只比前三段数字（Chrome 扩展版本不允许语义化后缀）
function cmpVersion(a, b) {
  const pa = String(a || '').split('.').map(Number);
  const pb = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

// 版本握手：扩展与内核版本不一致时提示。
// 扩展调用的是内核的本地 API（/add、/status），两边版本差了就可能出现
// 「扩展发过去的参数内核不认」这种静默失败，提前说一句比事后排查省事。
function checkStatus() {
  const extVersion = chrome.runtime.getManifest().version;
  chrome.runtime.sendMessage({ type: 'ping' }, r => {
    if (chrome.runtime.lastError) return;
    const el = $('#status');
    const tip = $('#version-tip');
    if (r && r.online) {
      el.textContent = `CDown 在线 v${r.version || ''}`;
      el.classList.add('on');
      const diff = cmpVersion(r.version, extVersion);
      if (diff !== 0) {
        tip.textContent = diff < 0
          ? `扩展 v${extVersion} 比内核 v${r.version} 新：请更新 CDown 桌面端（两者版本不一致时可能发送失败）`
          : `内核 v${r.version} 比扩展 v${extVersion} 新：请从 Releases 更新浏览器扩展`;
        tip.style.display = 'block';
      } else {
        tip.style.display = 'none';
      }
    } else {
      el.textContent = 'CDown 未运行';
      el.classList.remove('on');
      tip.style.display = 'none';
    }
  });
}

$('#send').addEventListener('click', () => {
  const url = $('#url').value.trim();
  if (!url) return toast('请输入链接', true);
  chrome.runtime.sendMessage({ type: 'send-url', url, source: '手动输入' }, r => {
    if (chrome.runtime.lastError) return toast(chrome.runtime.lastError.message, true);
    if (r && r.ok) { toast('已发送到 CDown'); $('#url').value = ''; }
  });
});
$('#url').addEventListener('keydown', e => { if (e.key === 'Enter') $('#send').click(); });
$('#refresh').addEventListener('click', loadMedia);
// 本页视频：直接把页面 URL 发给 CDown（视频站自动走 yt-dlp 全站解析）
$('#send-page').addEventListener('click', () => {
  if (!currentTab || !/^https?:/i.test(currentTab.url || '')) return toast('当前页面无法下载', true);
  chrome.runtime.sendMessage({ type: 'send-url', url: currentTab.url, source: '页面视频' }, r => {
    if (chrome.runtime.lastError) return toast(chrome.runtime.lastError.message, true);
    if (r && r.ok) toast('已发送页面到 CDown 解析');
  });
});
$('#port').addEventListener('change', () => {
  const port = Math.min(65535, Math.max(1024, Number($('#port').value) || 8780));
  chrome.storage.local.set({ port }, () => { toast('端口已保存: ' + port); checkStatus(); });
});

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab;
  const { port } = await chrome.storage.local.get('port');
  if (port) $('#port').value = port;
  checkStatus();
  loadMedia();
})();
