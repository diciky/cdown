// CDown - 定时下载
//
// 场景：白天下载会抢带宽，用户希望「凌晨 2 点自动开始、早上 7 点自动暂停」。
// 这里只做纯时间判断（可单测），真正的队列操作由主进程调用。
// 只按「时:分」命中，跨天、跨零点都天然正确；同一分钟的重复触发由调用方去重。

/** 'HH:MM' → 当天第几分钟；格式非法返回 null（界面上留空即为不启用） */
function parseHHMM(v) {
  const m = String(v || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/**
 * 判断某个时刻命中哪个动作。
 * 返回 'start' | 'stop' | null —— 两者配成同一分钟时以「开始」优先，
 * 否则用户把时间填重了会得到「刚开始就暂停」的怪行为。
 */
function actionAt(date, { start, stop } = {}) {
  const cur = date.getHours() * 60 + date.getMinutes();
  const s = parseHHMM(start);
  const e = parseHHMM(stop);
  if (s !== null && cur === s) return 'start';
  if (e !== null && cur === e) return 'stop';
  return null;
}

/** 展示用：把 'HH:MM' 规范化；非法输入返回空串 */
function normalize(v) {
  const m = parseHHMM(v);
  if (m === null) return '';
  const h = String(Math.floor(m / 60)).padStart(2, '0');
  const min = String(m % 60).padStart(2, '0');
  return `${h}:${min}`;
}

module.exports = { parseHHMM, actionAt, normalize };
