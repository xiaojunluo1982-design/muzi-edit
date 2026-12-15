#!/usr/bin/env node
/**
 * validate_director.js —— 导演层编排表闸门 v1.0（2026-11-01 立）
 *
 * 为什么要有它：plan_director.js 是规则引擎，给的是「下限」；agent 会按 schema 手改文案、
 * 改素材、改版式。改完不复核就会出现「人物缩了但画面是空的」「文案被截成半句」
 * 「素材引用不存在的文件」这类**渲完 40 分钟才发现**的问题。本脚本是渲染前的最后一道关。
 *
 * 用法：
 *   node scripts/validate_director.js --plan director_plan.json --body body_v4.mp4
 *   node scripts/validate_director.js --plan ... --duration 98.45 --out director_validate.json
 *   node scripts/validate_director.js --plan ... --strict        # WARN 也算失败
 *
 * 退出码：0 = PASS（或仅 WARN）；1 = FAIL
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 ? argv[i + 1] : d;
};
const has = (k) => argv.includes('--' + k);

const planPath = arg('plan', 'director_plan.json');
const bodyPath = arg('body');
const outPath = arg('out', 'director_validate.json');
const assetRoot = arg('assets', './assets');
const minCover = Number(arg('min-cover', 0.45));
const maxPip = Number(arg('max-pip', 0.45));
const maxText = Number(arg('max-text', 16));
const strict = has('strict');

if (!fs.existsSync(planPath)) {
  console.error('FAIL 找不到 plan：' + planPath);
  process.exit(1);
}
const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
const timeline = plan.timeline || [];
const meta = plan._meta || {};

// ---------- 时长 ----------
let duration = Number(meta.duration || arg('duration', 0));
if (!duration && bodyPath && fs.existsSync(bodyPath)) {
  const ffprobe = process.env.FFPROBE || 'ffprobe';
  const r = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', bodyPath], {
    encoding: 'utf8',
  });
  if (r.status === 0) duration = Number(String(r.stdout).trim());
}

const checks = [];
const add = (level, id, item, msg, hit) => checks.push({ level, id, item, msg, hit: hit || null });

// ---------- D0 结构 ----------
if (!meta.duration && !arg('duration')) {
  add('FAIL', 'D0', '结构', 'plan._meta.duration 缺失，且未传 --duration / --body');
} else if (!Number.isFinite(duration) || duration <= 0) {
  add('FAIL', 'D0', '结构', '拿不到成片时长');
} else {
  add('PASS', 'D0', '结构', `时长 ${duration.toFixed(2)}s · ${timeline.length} 段`);
}
if (!timeline.length) add('FAIL', 'D0', '结构', 'timeline 为空');
if (meta.fps && Number(meta.fps) !== 30) {
  add('WARN', 'D0', '结构', `fps=${meta.fps}，渲染链路按 30fps 出帧，请确认`);
}

// ---------- D1 覆盖连续 ----------
let gapAt = null;
let overlapAt = null;
if (timeline.length) {
  const first = timeline[0];
  if (first.t0 > 0.6) add('WARN', 'D1', '覆盖', `首段从 ${first.t0}s 开始，前 ${first.t0.toFixed(2)}s 无排布`);
  for (let i = 1; i < timeline.length; i++) {
    const d = timeline[i].t0 - timeline[i - 1].t1;
    if (d > 0.03 && !gapAt) gapAt = { at: timeline[i - 1].t1, gap: Number(d.toFixed(3)) };
    if (d < -0.03 && !overlapAt) overlapAt = { at: timeline[i].t0, overlap: Number((-d).toFixed(3)) };
  }
  const last = timeline[timeline.length - 1];
  if (duration && last.t1 < duration - 0.6) {
    add('FAIL', 'D1', '覆盖', `末段止于 ${last.t1}s，差片尾 ${(duration - last.t1).toFixed(2)}s 无排布`);
  }
  if (gapAt) add('FAIL', 'D1', '覆盖', `时间轴有空档：${gapAt.at}s 处缺 ${gapAt.gap}s`, gapAt);
  if (overlapAt) add('FAIL', 'D1', '覆盖', `时间轴有重叠：${overlapAt.at}s 处重叠 ${overlapAt.overlap}s`, overlapAt);
  if (!gapAt && !overlapAt) add('PASS', 'D1', '覆盖', '全片无空档、无重叠');
}

// ---------- D2 段时长 / D3 版式 ----------
const LIGHT = new Set(['kw', 'num', 'quote', 'cta']);
const HEAVY = new Set(['index', 'list', 'compare', 'asset_image', 'asset_video']);
const badLayout = [];
const badWeight = [];
for (const s of timeline) {
  if (!s.shot) {
    if (s.layout !== 'full') badLayout.push({ t: s.t0, why: `无镜头却 layout=${s.layout}` });
    continue;
  }
  const d = Number(s.t1) - Number(s.t0);
  if (d < 1.6) add('WARN', 'D2', '段时长', `${s.t0}s 段仅 ${d.toFixed(1)}s，动效可能来不及看清`, { at: s.t0, dur: d });
  if (d > 9) add('WARN', 'D2', '段时长', `${s.t0}s 段 ${d.toFixed(1)}s 偏长，建议拆`, { at: s.t0, dur: d });
  const t = s.shot.type;
  if (!LIGHT.has(t) && !HEAVY.has(t)) {
    add('FAIL', 'D3', '版式', `${s.t0}s 段未知镜头类型「${t}」`, { at: s.t0, type: t });
    continue;
  }
  if (LIGHT.has(t) && s.weight !== 'light') badWeight.push({ at: s.t0, type: t, weight: s.weight });
  if (HEAVY.has(t) && s.weight !== 'heavy') badWeight.push({ at: s.t0, type: t, weight: s.weight });
  if (s.weight === 'light' && s.layout !== 'full') badLayout.push({ at: s.t0, type: t, layout: s.layout });
  if (s.weight === 'heavy' && !/^pip_/.test(String(s.layout))) badLayout.push({ at: s.t0, type: t, layout: s.layout });
}
if (badLayout.length) {
  add('FAIL', 'D3', '版式', `${badLayout.length} 处 layout 与镜头不匹配（漂浮必须 full / 大面积必须 pip_*）`, badLayout.slice(0, 5));
} else if (!checks.some((c) => c.id === 'D3')) {
  add('PASS', 'D3', '版式', 'layout 与镜头类型全部匹配');
}
if (badWeight.length) add('FAIL', 'D3', '版式', `${badWeight.length} 处 weight 与镜头类型不匹配`, badWeight.slice(0, 5));

// ---------- D4 上屏文案 ----------
const TAIL = /(把|被|对|从|向|为|在|和|与|就|都|也|还|很|更|最|不|没|要|有|给|了|的|地|得|起|过|来|去|说|做|让|使|并|且|或|而|因|如|但|是|会|能|这|那)$/;
const textFails = [];
const pushText = (at, field, v) => {
  const s = String(v == null ? '' : v).trim();
  if (!s) return textFails.push({ at, field, why: '空文案' });
  const n = s.replace(/\s/g, '').length;
  if (n > maxText) textFails.push({ at, field, why: `超 ${maxText} 字（${n}）`, text: s });
  if (TAIL.test(s.replace(/\s/g, ''))) textFails.push({ at, field, why: '以虚词收尾，读起来断气', text: s });
  if (/[，,。；;：:]$/.test(s)) textFails.push({ at, field, why: '末尾带标点', text: s });
};
for (const s of timeline) {
  if (!s.shot) continue;
  const sh = s.shot;
  if (sh.text) pushText(s.t0, 'text', sh.text);
  if (sh.left) pushText(s.t0, 'left', sh.left);
  if (sh.right) pushText(s.t0, 'right', sh.right);
  if (sh.label) pushText(s.t0, 'label', sh.label);
  if (sh.type === 'asset_image' || sh.type === 'asset_video') {
    if (!sh.src) textFails.push({ at: s.t0, field: 'src', why: '素材镜头没给 src' });
  } else if (!sh.text && !sh.left && !sh.value && !(sh.items && sh.items.length)) {
    textFails.push({ at: s.t0, field: 'shot', why: '镜头没有任何可显示内容' });
  }
  if (sh.items && sh.items.length > 4) textFails.push({ at: s.t0, field: 'items', why: `清单 ${sh.items.length} 条超过 4 条上限` });
}
if (textFails.length) add('FAIL', 'D4', '上屏文案', `${textFails.length} 处文案不合格`, textFails.slice(0, 8));
else if (timeline.some((s) => s.shot)) add('PASS', 'D4', '上屏文案', `全部 ≤${maxText} 字、无悬空结尾`);

// ---------- D5 素材 ----------
const usedSrc = new Map();
const assetMissing = [];
for (const s of timeline) {
  const sh = s.shot;
  if (!sh || (sh.type !== 'asset_image' && sh.type !== 'asset_video')) continue;
  const src = String(sh.src || '');
  if (!src) continue;
  if (usedSrc.has(src)) assetMissing.push({ at: s.t0, src, why: `重复使用（首次 ${usedSrc.get(src)}s）` });
  else usedSrc.set(src, s.t0);
  const abs = path.isAbsolute(src) ? src : path.join(assetRoot, src);
  // 渲染时会映射到 remotion public 下的短名，源文件缺失才算 FAIL
  if (!fs.existsSync(abs)) assetMissing.push({ at: s.t0, src, why: '源文件不存在：' + abs });
}
if (assetMissing.length) add('FAIL', 'D5', '素材', `${assetMissing.length} 处素材有问题`, assetMissing.slice(0, 5));
else if (usedSrc.size) add('PASS', 'D5', '素材', `${usedSrc.size} 个素材引用有效且不重复`);

// ---------- D6 覆盖率 / D7 人物在画面 ----------
const anim = timeline.filter((s) => s.shot).reduce((a, s) => a + (s.t1 - s.t0), 0);
const pip = timeline.filter((s) => s.weight === 'heavy').reduce((a, s) => a + (s.t1 - s.t0), 0);
const cover = duration ? anim / duration : 0;
const pipRatio = duration ? pip / duration : 0;
const round = (x) => Math.round(x * 1000) / 1000;
const pct = (x) => Math.round(x * 1000) / 10; // 26.2 而不是 26.200000000000003
if (duration) {
  if (cover < minCover) {
    add('FAIL', 'D6', '覆盖率', `有画面占比 ${(pct(cover)).toFixed(0)}% < 下限 ${(minCover * 100).toFixed(0)}%`);
  } else if (cover > 0.85) {
    add('WARN', 'D6', '覆盖率', `有画面占比 ${(pct(cover)).toFixed(0)}% 偏高，老板全屏露脸时间被挤压`);
  } else {
    add('PASS', 'D6', '覆盖率', `有画面 ${pct(cover)}%`);
  }
  if (pipRatio > maxPip) {
    add('WARN', 'D7', '人物在画面', `缩人占比 ${(pct(pipRatio)).toFixed(0)}% > ${(maxPip * 100).toFixed(0)}%，人物长时间不在主画面`);
  } else {
    add('PASS', 'D7', '人物在画面', `缩人 ${pct(pipRatio)}%（上限 ${(maxPip * 100).toFixed(0)}%）`);
  }
}
let run = 0;
let maxRun = 0;
for (const s of timeline) {
  if (s.weight === 'heavy') {
    run += 1;
    maxRun = Math.max(maxRun, run);
  } else run = 0;
}
if (maxRun > 2) add('WARN', 'D7', '人物在画面', `连续 ${maxRun} 段缩人，建议中间插一段还原全屏`);

// ---------- D8 钩子 ----------
if (timeline.length && !timeline[0].shot) {
  add('WARN', 'D8', '钩子', '首段没有镜头，开头 3s 是纯口播');
}

// ---------- D9 版式过渡（切点间距） ----------
// 过渡以切点为中心 ±0.175s（总 0.35s）。两个切点挨得比 0.35s 还近，两段过渡就会互相叠，
// 观感上又是一次「闪两次」。这里只校验前提条件；真正的观感问题靠渲完抽帧量左上角灰度。
const TRANS = 0.35;
const bounds = [];
for (let i = 1; i < timeline.length; i++) {
  const a = timeline[i - 1].layout || 'full';
  const b = timeline[i].layout || 'full';
  if (a !== b) bounds.push({ at: Number(timeline[i].t0), a, b });
}
const tooClose = [];
for (let i = 1; i < bounds.length; i++) {
  const gap = bounds[i].at - bounds[i - 1].at;
  if (gap < TRANS) tooClose.push({ prev: bounds[i - 1].at, at: bounds[i].at, gap: Number(gap.toFixed(2)) });
}
if (tooClose.length) {
  add('FAIL', 'D9', '版式过渡', `${tooClose.length} 处版式切点间距 < ${TRANS}s，过渡会重叠`, tooClose.slice(0, 5));
} else if (bounds.length) {
  add('PASS', 'D9', '版式过渡', `${bounds.length} 处切点，间距均 ≥ ${TRANS}s（每处只过渡一次）`);
}

// ---------- 汇总 ----------
const fail = checks.filter((c) => c.level === 'FAIL').length;
const warn = checks.filter((c) => c.level === 'WARN').length;
const pass = checks.filter((c) => c.level === 'PASS').length;
const status = fail || (strict && warn) ? 'FAIL' : 'PASS';

const result = {
  generator: 'validate_director',
  version: '1.0',
  at: new Date().toISOString(),
  plan: planPath,
  // 指纹：下游预检 用它判断「编排表是不是在校验之后又被改过」
  planMd5: require('crypto').createHash('md5').update(fs.readFileSync(planPath)).digest('hex').slice(0, 12),
  duration: duration ? round(duration) : null,
  status,
  pass,
  warn,
  fail,
  stats: { shots: timeline.filter((s) => s.shot).length, cover: round(cover), pipRatio: round(pipRatio), assets: usedSrc.size },
  checks,
};
fs.writeFileSync(outPath, JSON.stringify(result, null, 1), 'utf8');

const icon = { PASS: '  OK ', WARN: ' WARN', FAIL: ' FAIL' };
for (const c of checks) console.log(`${icon[c.level]} [${c.id}] ${c.item} — ${c.msg}`);
console.log(`\n${status}  段 ${result.stats.shots} · 有画面 ${(pct(cover)).toFixed(0)}% · 缩人 ${(pct(pipRatio)).toFixed(0)}%  → ${outPath}`);
process.exit(status === 'PASS' ? 0 : 1);
