#!/usr/bin/env node
/**
 * subs_avoid_pip.js —— 导演层专用：字幕避让右下人物圆窗/圆角窗 v1.0（2026-11-01 立）
 *
 * 为什么需要：
 *   字幕样式 t11 = 52px / MarginV 260 / 两行 → 文字实际占 y≈896–1020。
 *   导演层的人物圆窗是 (452,930,240,240)、圆角方窗是 (440,900,250,333)。
 *   ⇒ 右下角必然打架：第二行字尾会压到圆窗弧边上（实测第二行 8 字 = 416px 宽，右沿到 x=568）。
 *   直接硬烧就是「白字糊在脸上」。
 *
 * 做法：只在**人物缩小**的时段把字幕整体抬高到圆窗上方，其余时段保持 profile 原位置不动。
 *   · 抬升量按窗口顶边算：抬到 y=896（字底）→ 圆窗顶 930 之上留 34px 安全距
 *   · 跨边界的字幕事件**从边界处切开**，避免一句话中途跳位
 *   · 只加行内覆盖标签 {\an2\pos(...)}，**不动 Style 行** ⇒ 下游预检的 V5 字体校验照旧通过
 *
 * 用法：
 *   node scripts/subs_avoid_pip.js --ass subtitles.ass --plan director_plan.json --out subtitles_pip.ass
 *   node scripts/subs_avoid_pip.js --ass a.ass --plan p.json --out b.ass --lift 140   # 自定义抬升
 *
 * 注意：没有 pip 段时直接原样复制输出，不报错（纯漂浮片也走这条链路）。
 */
const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 ? argv[i + 1] : d;
};

const assPath = arg('ass');
const planPath = arg('plan');
const outPath = arg('out');
const lift = Number(arg('lift', 124)); // 1020 → 896

if (!assPath || !outPath) {
  console.error('用法: node subs_avoid_pip.js --ass subtitles.ass --plan director_plan.json --out subtitles_pip.ass');
  process.exit(2);
}
if (!fs.existsSync(assPath)) {
  console.error('ERR 找不到 ass：' + assPath);
  process.exit(1);
}

// ---------- 1. 读出 pip 时段（人物被缩小的段） ----------
let pipRanges = [];
if (planPath && fs.existsSync(planPath)) {
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  pipRanges = (plan.timeline || [])
    .filter((s) => s.layout && s.layout !== 'full')
    .map((s) => ({ t0: Number(s.t0), t1: Number(s.t1), layout: s.layout }));
}
if (!pipRanges.length) {
  fs.copyFileSync(assPath, outPath);
  console.log('本片没有人物缩小段（无 pip_*）→ 字幕原样输出：' + outPath);
  process.exit(0);
}

// ---------- 2. 解析 ass ----------
const raw = fs.readFileSync(assPath, 'utf8');
const lines = raw.split(/\r?\n/);

// 从 Style 行读出 Alignment / MarginV / PlayResY，算出「默认字底 y」
let playResX = 720;
let playResY = 1280;
let marginV = 260;
let align = 2;
for (const ln of lines) {
  const mx = /^PlayResX:\s*(\d+)/.exec(ln);
  if (mx) playResX = Number(mx[1]);
  const my = /^PlayResY:\s*(\d+)/.exec(ln);
  if (my) playResY = Number(my[1]);
  if (/^Style:/.test(ln)) {
    const f = ln.slice(6).split(',');
    if (f.length >= 22) {
      align = Number(f[18]) || 2;
      marginV = Number(f[21]) || 260;
    }
  }
}
const baseBottom = playResY - marginV; // 1020
const targetBottom = baseBottom - lift; // 896
const cx = Math.round(playResX / 2);

// ---------- 3. 时间工具 ----------
const t2s = (t) => {
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(t.trim());
  if (!m) return NaN;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
};
const s2t = (s) => {
  const cs = Math.round(s * 100);
  const h = Math.floor(cs / 360000);
  const mi = Math.floor((cs % 360000) / 6000);
  const se = Math.floor((cs % 6000) / 100);
  const cc = cs % 100;
  return `${h}:${String(mi).padStart(2, '0')}:${String(se).padStart(2, '0')}.${String(cc).padStart(2, '0')}`;
};

// 某时刻是否落在 pip 段内
const inPip = (t) => pipRanges.some((r) => t >= r.t0 - 1e-6 && t < r.t1 - 1e-6);

// 一段 [a,b) 内所有 pip 边界
const cuts = (a, b) => {
  const xs = [a, b];
  for (const r of pipRanges) for (const x of [r.t0, r.t1]) if (x > a + 1e-6 && x < b - 1e-6) xs.push(x);
  return xs.sort((p, q) => p - q);
};

// ---------- 4. 逐条处理 ----------
let splitCount = 0;
let liftCount = 0;
const out = [];
const FMT = 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text';

for (const ln of lines) {
  if (!/^Dialogue:/.test(ln)) {
    out.push(ln);
    continue;
  }
  const head = ln.slice('Dialogue:'.length);
  // 前 9 个字段用逗号切（Text 里可能还有逗号，所以切 9 段）
  const parts = [];
  let rest = head;
  for (let i = 0; i < 9; i++) {
    const p = rest.indexOf(',');
    if (p < 0) break;
    parts.push(rest.slice(0, p));
    rest = rest.slice(p + 1);
  }
  if (parts.length < 9) {
    out.push(ln);
    continue;
  }
  const [layer, start, end, style, name, ml, mr, mv, effect] = parts;
  const text = rest;
  const a = t2s(start);
  const b = t2s(end);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) {
    out.push(ln);
    continue;
  }
  const xs = cuts(a, b);
  if (xs.length <= 2 && !inPip((a + b) / 2)) {
    out.push(ln); // 整条都不在 pip 段内，原样保留
    continue;
  }
  if (xs.length > 2) splitCount++;
  for (let i = 0; i < xs.length - 1; i++) {
    const s0 = xs[i];
    const s1 = xs[i + 1];
    if (s1 - s0 < 0.08) continue; // 太短的分片丢掉，避免闪一下
    const pip = inPip((s0 + s1) / 2);
    if (pip) liftCount++;
    const t = pip ? `{\\an${align}\\pos(${cx},${targetBottom})}` + text : text;
    out.push(`Dialogue: ${layer},${s2t(s0)},${s2t(s1)},${style},${name},${ml},${mr},${mv},${effect},${t}`);
  }
}

fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, out.join('\n'), 'utf8');
console.log(
  `pip 段 ${pipRanges.length} 处 · 抬升 ${lift}px（字底 ${baseBottom}→${targetBottom}）· ` +
  `切开跨段字幕 ${splitCount} 条 · 抬升事件 ${liftCount} 条 → ${outPath}`
);
