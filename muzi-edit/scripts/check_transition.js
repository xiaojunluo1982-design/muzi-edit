'use strict';
/**
 * check_transition.js —— 版式过渡单调性自检（导演层专用闸门）
 *
 * 背景：版式过渡一旦「出段尾 0.35s」和「进段头 0.35s」各写一遍，同一个过渡就会被执行两次，
 * 成片上表现为「人物缩两次、闪两次」。肉眼盯 100 秒成片很难稳定发现，所以做成机器检查。
 *
 * 原理：全屏时画面最左边缘是人物所在房间（亮），缩人时是深色背景（暗）。
 * 沿最左边缘取一条窄带，压成 1px 灰度曲线；跨一个版式切点，曲线必须**单调**。
 * 出现「亮→暗→亮」的回头 ⇒ 同一个过渡被算了两遍。
 *
 * 采样位置必须是**画面最左边缘**（默认 x=2，宽 20）：
 * 镜头卡片的 STAGE 安全区从 x≈40 起，采样进 STAGE 会被素材图/卡片干扰而误报。
 *
 * 用法：
 *   node scripts/check_transition.js --video director.mp4 --plan director_plan.json
 *   node scripts/check_transition.js --video old.mp4 --plan plan.json --win 0.6
 * 退出码：0 = 全部单次过渡；1 = 有重复过渡；2 = 参数错误
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { FFMPEG } = require('./_ff.js');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const k = String(process.argv[i] || '');
  if (!k.startsWith('--')) continue;
  const key = k.slice(2);
  const v = process.argv[i + 1];
  if (v && !String(v).startsWith('--')) { args[key] = v; i++; } else { args[key] = true; }
}

if (!args.video || !args.plan) {
  console.error('用法: node scripts/check_transition.js --video director.mp4 --plan director_plan.json [--win 0.45]');
  console.error('      --sample "crop=20:600:2:340,scale=1:1"  采样区（默认画面最左边缘，避开 STAGE 卡片区）');
  console.error('      --win 0.45                              切点前后各取多少秒');
  process.exit(2);
}

const planPath = path.resolve(args.plan);
const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
const timeline = plan.timeline || [];
if (!timeline.length) {
  console.error('FAIL director_plan.json 里没有 timeline');
  process.exit(2);
}

// 版式切点：相邻两段 layout 不同处
const bounds = [];
for (let i = 1; i < timeline.length; i++) {
  const a = timeline[i - 1].layout || 'full';
  const b = timeline[i].layout || 'full';
  if (a !== b) bounds.push({ at: Number(timeline[i].t0), from: a, to: b });
}
if (!bounds.length) {
  console.log('没有版式切点（全片同一版式），跳过');
  process.exit(0);
}

const WIN = Number(args.win) || 0.45;
const SAMPLE = args.sample || 'crop=20:600:2:340,scale=1:1';
const tmp = path.join(path.dirname(planPath), '_chk_trans.raw');

let bad = 0;
const rows = [];
for (const bd of bounds) {
  const start = Math.max(0, bd.at - WIN);
  const dur = WIN * 2;
  execFileSync(FFMPEG, [
    // -ss 放在 -i 之后：精确 seek。放前面是快速 seek，会落在关键帧上，量出来的曲线不可信
    '-y', '-v', 'error', '-i', args.video, '-ss', String(start), '-t', String(dur),
    '-vf', SAMPLE, '-f', 'rawvideo', '-pix_fmt', 'gray', tmp,
  ]);
  const v = [...fs.readFileSync(tmp)];
  try { fs.unlinkSync(tmp); } catch (e) { /* ignore */ }

  // 总变差（Total Variation）：单调变化时 ≈ 净变化；往返一次会接近净变化的两倍
  let tv = 0;
  for (let i = 1; i < v.length; i++) tv += Math.abs(v[i] - v[i - 1]);
  const delta = Math.abs(v[v.length - 1] - v[0]);
  const budget = delta * 1.6 + 45;
  const ok = tv <= budget;
  if (!ok) bad++;
  rows.push({ at: bd.at, from: bd.from, to: bd.to, tv, delta, budget, ok, curve: v });
}

for (const r of rows) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'} 切点 ${r.at.toFixed(2)}s  ${r.from} → ${r.to}  TV=${r.tv} 净变化=${r.delta} 容差=${Math.round(r.budget)}`);
  console.log('     ' + r.curve.map((x) => String(x).padStart(3)).join(' '));
}

console.log('');
if (bad) {
  console.log(`FAIL  ${bad}/${rows.length} 处过渡不单调 —— 疑似同一个过渡被算了两次（出段尾 + 进段头）`);
  console.log('      修法：过渡改成以切点为中心、全片只算一次，区间 [切点-0.175s, 切点+0.175s]');
  process.exit(1);
}
console.log(`PASS  ${rows.length} 处切点均为单次过渡`);
process.exit(0);
