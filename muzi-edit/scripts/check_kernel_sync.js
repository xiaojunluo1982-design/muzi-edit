#!/usr/bin/env node
'use strict';
/**
 * check_kernel_sync.js —— 剪辑内核双副本一致性核验
 * （muzi 剪辑内核 · 2026-11-01 立）
 *
 * ⭐ 为什么需要它（真实事故）
 *   2026-11-01 这轮把「字级切点 / 机器指纹 / 成片反向校验 / 长素材分段 ASR / 字幕 t11」
 *   全部进了 production-edition（生产版），却忘了同步 muzi-edit（对外通用版）。
 *   于是「牧子剪辑」这个对外 skill 里，plan_cut_by_words 还是没有指纹的老版本 ——
 *   别人拿去用，剪点可审计这件事根本不存在。
 *   更早一次（2026-10-16）也是同一个病：改了一边没 cp，两边悄悄分叉三天。
 *
 *   ⇒ 把「两边必须一致」从口头约定变成一条可执行的检查。
 *
 * ⭐ 口径
 *   KERNEL 里的文件 = **剪辑内核**，两份 skill 必须逐字节一致（md5 相同）。
 *   LOCAL_ONLY 里的文件 = 故意分叉的**账号绑定差异**（生产版硬编码本机路径 / 入口绑定），
 *   这类只报告「差异字节数」，不判 FAIL。
 *
 * 用法
 *   node check_kernel_sync.js                       # 默认比对同级目录的 muzi-edit / production-edition
 *   node check_kernel_sync.js --a <dir> --b <dir>   # 指定两份 scripts 目录
 *   node check_kernel_sync.js --fix                 # 用 A（上游）覆盖 B 中不一致的内核件
 *
 * 退出码：0 = 全部一致（或有 LOCAL_ONLY 差异）；2 = 内核件分叉 / 缺失
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------------- 参数 ----------------
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i];
  if (!k.startsWith('--')) continue;
  const key = k.slice(2);
  const v = process.argv[i + 1];
  if (v && !v.startsWith('--')) { args[key] = v; i++; } else { args[key] = true; }
}

const SKILLS = path.resolve(__dirname, '..', '..');
const A = path.resolve(args.a || path.join(SKILLS, 'muzi-edit', 'scripts'));
const B = path.resolve(args.b || path.join(SKILLS, 'production-edition', 'scripts'));

// 剪辑内核：必须逐字节一致
const KERNEL = [
  '_ff.js',                  // ffmpeg 调用封装
  'probe.js',                // 素材体检
  'extract_audio.js',        // 抽 16k 单声道
  'asr_full.js',             // 长素材分段 ASR（64KB 截断的解药）
  'plan_cut_by_words.js',    // 字级定剪点 + cut_plan_meta 机器指纹
  'build_join.js',           // 剪段拼接
  'remap_asr_by_keeps.js',   // 字幕时间轴重映射
  'asr_to_ass.js',           // 生成 ASS（断行用字级 gap 判词边界）
  'burn_subs.js',            // 烧字幕
  '_sub_styles.js',          // 字幕样式库（t11 在内）
  'cut_verify.js',           // 成片反向校验（V1–V5）
  'plan_director.js',        // 导演层编排：通读文案 → 漂浮动效 / 大面积镜头
  'validate_director.js',    // 编排表闸门（D0–D9）：渲染前拦空档/半句/素材缺失/切点过密
  'subs_avoid_pip.js',       // 导演层字幕避让右下圆窗（只加行内 \pos，不动 Style）
  'check_transition.js',     // 版式过渡单调性自检（抓「缩两次、闪两次」）
  '../motion/render_director.js', // 按编排渲染整片（人物全屏↔圆窗）
  '../motion/Director.tsx',  // 主合成（Remotion）
  '../motion/Shots.tsx',     // 镜头组件库（漂浮 4 类 + 大面积 5 类）
  'check_kernel_sync.js',    // 本脚本
];

// 故意分叉：生产版绑定本机路径 / 账号口径，不要求一致
const LOCAL_ONLY = [
  'make_cover.py',   // 封面：生产版吃 profiles/profile，通用版走环境变量
  'trim_silence.py', // 节奏：生产版倍速与气口取自 profile.trimSilence
  'verify_cuts.py',  // 早期剪辑校验（已被 cut_verify.js 覆盖，保留兼容）
];

const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
const size = (p) => { try { return fs.statSync(p).size; } catch (e) { return -1; } };
const exists = (p) => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } };

console.log('A（上游）= ' + A);
console.log('B（消费）= ' + B);
console.log('');

let fail = 0;
let fixed = 0;

console.log('【内核件 · 必须一致】');
for (const f of KERNEL) {
  const pa = path.join(A, f);
  const pb = path.join(B, f);
  if (!exists(pa) && !exists(pb)) { console.log(`  ?? ${f}  两边都没有`); fail++; continue; }
  if (!exists(pa)) { console.log(`  ✗  ${f}  只缺 A（上游）`); fail++; continue; }
  if (!exists(pb)) {
    if (args.fix) { fs.copyFileSync(pa, pb); console.log(`  +  ${f}  已从 A 复制到 B`); fixed++; continue; }
    console.log(`  ✗  ${f}  只缺 B（消费端没同步）`); fail++; continue;
  }
  const ha = md5(pa);
  const hb = md5(pb);
  if (ha === hb) { console.log(`  ✓  ${f}  ${ha.slice(0, 12)}`); continue; }
  if (args.fix) {
    fs.copyFileSync(pa, pb);
    console.log(`  ↻  ${f}  分叉已修：${ha.slice(0, 8)} → ${md5(pb).slice(0, 8)}`);
    fixed++; continue;
  }
  console.log(`  ✗  ${f}  **分叉**  A=${ha.slice(0, 12)}(${size(pa)}B)  B=${hb.slice(0, 12)}(${size(pb)}B)`);
  fail++;
}

console.log('');
console.log('【账号绑定件 · 允许差异】');
for (const f of LOCAL_ONLY) {
  const pa = path.join(A, f);
  const pb = path.join(B, f);
  if (!exists(pa) || !exists(pb)) { console.log(`  -  ${f}  仅一边存在（可接受）`); continue; }
  const ha = md5(pa); const hb = md5(pb);
  if (ha === hb) console.log(`  ✓  ${f}  恰好一致`);
  else console.log(`  ~  ${f}  差异 A=${size(pa)}B / B=${size(pb)}B（预期内）`);
}

console.log('');
if (fail) {
  console.log(`FAIL  ${fail} 个内核件不一致 / 缺失。`);
  console.log('      修法：先确认「哪边是新版」，把新版 cp 到旧版那一侧，再复跑本脚本。');
  console.log('      ⛔ 不要两边各改一半 —— 这正是分叉的成因。');
  process.exit(2);
}
console.log('PASS  内核件全部一致' + (fixed ? `（本次修复 ${fixed} 个）` : '') + '。');
