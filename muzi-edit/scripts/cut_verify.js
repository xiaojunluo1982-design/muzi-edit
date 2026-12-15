#!/usr/bin/env node
/**
 * cut_verify.js —— 成片反向校验（剪辑线硬闸门）
 * muzi 剪辑内核 · 2026-11-01 建立（事故：sample_clip / sample_clip 两条成片都有口误重复未删净）
 * 🔴 剪辑内核件：muzi-edit/scripts/ 与 production-edition/scripts/ **必须逐字节一致**（check_kernel_sync.js 核）
 *    本脚本本身**不含任何账号数据**：字体权威值走 `--profile` 可选加载，不传则 V5 只 WARN 不 FAIL。
 *
 * ⭐ 为什么需要它：
 *   剪辑是「正向」操作 —— 我说删了就是删了，没人复核。上一轮按【句级】时间戳落切点，
 *   句内的「能够用在什么话 / 那这些问题可能×2 / 所以说客所以说客户 / 帮…帮」全部漏掉。
 *   光靠"下次更仔细"不可能 100%：人眼会疲劳，ASR 句粒度天生比口误粗。
 *
 *   ⇒ 闸门放在【成片出口】：不看我怎么剪的，只看剪完还剩什么。
 *     只要成片转写里还有相邻重复 / 半句 / 残口水词，就 FAIL，发布不出去。
 *     这才是"100% 不出错"的真实含义 —— 不是保证一次剪对，是保证错的发不出去。
 *
 * 检查项：
 *   V1 DUP     重复（字级滑动扫描：叠字 / 短语重复 / 改口重说）
 *   V2 HALF    半句（句末落在连词/副词上，如「……确实」「……然后」）
 *   V3 FILLER  口水词残留（呃/嗯/额）
 *   V4 COVER   要点覆盖（--keep-list：该保留的必须保留，缺一条 FAIL）
 *   V5 STYLE   字幕样式合规（--ass：字体/颜色/倾斜/阴影 必须等于 profile 权威值）
 *
 * 用法：
 *   node cut_verify.js --asr <成片ASR.json> --out <cut_verify.json> \
 *     [--ass subtitles.ass] [--profile your-profile] [--keep-list keep.json]
 *
 * 退出码：0 = PASS/WARN；2 = FAIL（阻断发布）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- 参数 ----------
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith('--')) {
    const k = process.argv[i].slice(2);
    args[k] = (process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) ? process.argv[++i] : true;
  }
}
if (!args.asr) { console.error('ERR 缺 --asr <成片ASR.json>'); process.exit(3); }
if (!fs.existsSync(args.asr)) { console.error('ERR ASR 不存在: ' + args.asr); process.exit(3); }

const FILLERS = ['呃', '嗯', '额', '唔', '诶'];
const FILLER_SOFT = ['啊'];
// 句末落这些 = 话说半截（后面本来还有）
const TAIL_HARD = ['确实', '其实', '然后', '因为', '所以', '但是', '可是', '就是', '如果',
  '而且', '或者', '这个', '那个', '我们', '他们', '的话', '包括', '甚至', '比如说'];
const TAIL_SOFT = ['的', '那', '和', '是', '在', '就', '也', '而', '把', '被', '让', '给', '对', '跟'];
// 尾字与下句首字相同时的合法情况
const LEGIT_TAIL = new Set(['的', '了', '啊', '吧', '嘛', '呀']);
// 中文本身合法的叠词，不算结巴
const LEGIT_DOUBLE = new Set(['看', '说', '想', '试', '问', '慢', '好', '刚', '多', '常', '每', '各',
  '点', '些', '种', '个', '天', '年', '人', '一', '等', '渐', '仅', '偏', '稍', '微', '暗', '悄']);
// 两字重复里只有这些才算结巴（其余「很多很多」属正常口语）
const CONNECT2 = new Set(['那么', '就是', '因为', '所以', '但是', '然后', '这个', '那个',
  '我们', '你们', '他们', '如果', '而且', '或者', '可能', '其实', '什么', '怎么']);

// ---------- 读 ASR ----------
const raw = JSON.parse(fs.readFileSync(args.asr, 'utf8'));
const utts = raw.utterances || (raw.result && raw.result.utterances) || [];
if (!utts.length) { console.error('ERR ASR 里没有 utterances'); process.exit(3); }

const W = [];
for (const u of utts) {
  const ws = (u.words || []).filter(w => String(w.text || '').trim() !== '');
  if (ws.length) {
    for (const w of ws) W.push({ t: w.text.trim(), s: w.start_time / 1000, e: w.end_time / 1000 });
  } else {
    const t = String(u.text || '').replace(/\s+/g, '');
    if (!t) continue;
    const span = (u.end_time - u.start_time) / 1000 / t.length;
    [...t].forEach((ch, k) => W.push({
      t: ch, s: u.start_time / 1000 + k * span, e: u.start_time / 1000 + (k + 1) * span,
    }));
  }
}
if (!W.length) { console.error('ERR 逐字表为空'); process.exit(3); }
const T = W.map(w => w.t);
const N = T.length;

const checks = [];
const add = (level, id, item, msg, hit) => checks.push({ level, id, item, msg, hit: hit || null });

// ---------- V1 重复（字级滑动扫描，不依赖停顿切块） ----------
// 原理：同一串字在 16 字以内、4 秒以内出现两次 → 一定是重说/结巴。
//       n≥3 直接 FAIL；n=2 只在连词表内 FAIL（避免「很多很多」误报）；
//       n=1 只在紧邻（lag1）且非合法叠词时 FAIL。
let dupN = 0;
const MAX_REPORT = 12;
const eq = (a, b, n) => { for (let k = 0; k < n; k++) if (T[a + k] !== T[b + k]) return false; return true; };
// ★ 关键判据：改口必然伴随气口；排比/枚举（「经营数据的梳理、财务数据的梳理」）是连读的。
//   两次重复之间没有 ≥0.20s 停顿 → 判为修辞排比，不报。
const hasPause = (a, b) => {
  for (let k = a; k < b; k++) if (W[k + 1] && W[k + 1].s - W[k].e >= 0.20) return true;
  return false;
};

let i = 0;

// ---- 并列句豁免名单（2026-11-09 新增）--------------------------------------
// 起因（r177 / sample_clip）：V1 把**正向并列**判成口吃 ——
//   「第一个就是内容的生产 / 内容的分发 / 流量获客」「内容的自动化生产线 / 销售客服的自动化生产线」
//   这两处中间隔着 0.2s+ 气口，触发 hasPause 的"排比"豁免失效，于是硬 FAIL，卡住烧字幕。
// ⇒ 允许显式豁免，但**必须带理由与确认人**（why ≥ 8 字 + approvedBy），
//   且豁免项一律记进 cut_verify.json，送审时能看见"这里为什么放过"——不是悄悄放宽。
//   格式：[{"text":"内容的","why":"并列枚举：内容的生产、内容的分发","approvedBy":"核对原文"}]
const ALLOW_REPEAT = new Map();
let allowN = 0;
const allowHits = [];
if (args['allow-repeat']) {
  if (!fs.existsSync(args['allow-repeat'])) {
    console.error('ERR 找不到 --allow-repeat 文件: ' + args['allow-repeat']);
    process.exit(3);
  }
  const raw = JSON.parse(fs.readFileSync(args['allow-repeat'], 'utf8'));
  for (const e of (Array.isArray(raw) ? raw : [])) {
    const t = String(e.text || '').replace(/\s/g, '');
    if (!t) continue;
    if (!e.why || String(e.why).length < 8 || !e.approvedBy) {
      console.error('WARN 豁免项缺 why(≥8字)/approvedBy，已忽略：「' + t + '」');
      continue;
    }
    ALLOW_REPEAT.set(t, e);
  }
  console.log('豁免名单 ' + ALLOW_REPEAT.size + ' 条（并列句，非口误）');
}

while (i < N && dupN < MAX_REPORT) {
  let hit = null;
  const maxN = Math.min(8, N - i);
  // 长优先：先找最长的重复段，报出来更可读
  for (let n = maxN; n >= 2 && !hit; n--) {
    for (let L = 1; L <= 16 && !hit; L++) {
      if (i + L + n > N) break;
      if (L - n > 6) continue;   // 改口重说是紧挨着的：中间最多夹 6 个字；夹更多 = 各说各的句子
      const dt = W[i + L].s - W[i + n - 1].e;
      if (dt > 4.0) break;
      if (dt < -0.05) continue;
      if (!eq(i, i + L, n)) continue;
      const txt = T.slice(i, i + n).join('');
      if (n === 2 && !CONNECT2.has(txt)) continue;
      if (n === 1 && (L !== 1 || LEGIT_DOUBLE.has(txt) || LEGIT_TAIL.has(txt))) continue;
      if (!hasPause(i, i + L + n - 1)) continue;   // 连读 = 排比，不报
      hit = { n, L, txt };
    }
  }
  if (!hit) { i++; continue; }
  if (ALLOW_REPEAT.has(hit.txt)) {
    allowN++;
    allowHits.push('「' + hit.txt + '」@' + W[i + hit.L].s.toFixed(2) + 's');
    i += hit.L;
    continue;
  }
  const at = W[i + hit.L].s.toFixed(2) + 's';
  const label = hit.n === 1 ? '重复·叠字结巴' : hit.n === 2 ? '重复·短词重复' : '重复·短语重说';
  add('FAIL', 'V1', label,
    `「${hit.txt}」（${hit.n} 字）在 ${hit.L} 字后又说一遍 @${at} —— 保留后一次，删前一次（含中间的气口）`,
    { at, text: hit.txt, lag: hit.L });
  dupN++;
  i += hit.L;   // 跳过前一次，避免同一处反复报
}

// 补充：跨停顿的「末字=首字」（帮 | 帮我们去干…）—— 上面 lag1 已覆盖紧邻，这里兜停顿大的
for (let k = 0; k + 1 < N; k++) {
  if (T[k] !== T[k + 1]) continue;
  const gap = W[k + 1].s - W[k].e;
  if (gap >= 0.25 && gap < 1.5 && !LEGIT_DOUBLE.has(T[k]) && !LEGIT_TAIL.has(T[k])) {
    const at = W[k + 1].s.toFixed(2) + 's';
    if (checks.some(c => c.hit && c.hit.at === at)) continue;
    add('FAIL', 'V1', '重复·结巴（跨停顿）',
      `「${T[k]}」重复、中间隔了 ${gap.toFixed(2)}s 气口 @${at} —— 删前一个`, { at, text: T[k] });
    dupN++;
  }
}
if (!dupN) add('PASS', 'V1', '重复', '成片无叠字 / 重说 / 改口残留');
if (allowN) add('PASS', 'V1', '重复·豁免', `${allowN} 处按名单豁免（并列句，非口误）：` + allowHits.join(' '));

// ---------- V2 半句 ----------
const norm = s => String(s).replace(/[\s，。、！？；：""''（）,.!?;:()]/g, '');
let halfN = 0;
utts.forEach((u, k) => {
  const txt = norm(u.text || '');
  if (!txt) return;
  const end2 = txt.slice(-2), end1 = txt.slice(-1);
  if (TAIL_HARD.includes(end2)) {
    add('FAIL', 'V2', '半句·句末连词', `句${k} 以「…${end2}」收尾@${(u.end_time / 1000).toFixed(2)}s —— 话说半截，后文被剪掉了`, { at: (u.end_time / 1000).toFixed(2) + 's', text: end2 });
    halfN++;
  } else if (TAIL_SOFT.includes(end1)) {
    add('WARN', 'V2', '半句·句末尾字', `句${k} 以「${end1}」收尾@${(u.end_time / 1000).toFixed(2)}s —— 确认不是断在半句`, { at: (u.end_time / 1000).toFixed(2) + 's', text: end1 });
    halfN++;
  }
});
if (!halfN) add('PASS', 'V2', '半句', '句末均落在完整语义上');

// ---------- V3 口水词 ----------
const fills = W.filter(w => FILLERS.includes(w.t));
if (!fills.length) add('PASS', 'V3', '口水词', '无「呃/嗯/额」残留');
else if (fills.length <= 2) add('WARN', 'V3', '口水词', `残留 ${fills.length} 处：` + fills.map(w => w.t + '@' + w.s.toFixed(1)).join(' '));
else add('FAIL', 'V3', '口水词', `残留 ${fills.length} 处「呃/嗯/额」，超上限 2：` + fills.slice(0, 8).map(w => w.t + '@' + w.s.toFixed(1)).join(' '));

// ---------- V4 要点覆盖 ----------
const fullText = norm(T.join(''));
if (args['keep-list']) {
  if (!fs.existsSync(args['keep-list'])) add('FAIL', 'V4', '要点覆盖', '找不到 keep-list: ' + args['keep-list']);
  else {
    const kl = JSON.parse(fs.readFileSync(args['keep-list'], 'utf8'));
    const list = (Array.isArray(kl) ? kl : (kl.keep || [])).map(x => (typeof x === 'string' ? x : x.text));
    const miss = list.filter(x => !fullText.includes(norm(x)));
    if (!miss.length) add('PASS', 'V4', '要点覆盖', `${list.length} 条要点全部命中`);
    else add('FAIL', 'V4', '要点覆盖', `漏 ${miss.length}/${list.length} 条必须保留的要点：` + miss.map(m => '「' + m + '」').join('、'), { miss });
  }
} else {
  add('WARN', 'V4', '要点覆盖', '未提供 --keep-list，跳过（建议每条片写 keep.json）');
}

// ---------- V5 字幕样式（字体规则闸门） ----------
function findProfile(name) {
  const cands = [];
  if (name && /\.json$/i.test(name)) cands.push(name);
  if (name) {
    if (process.env.SKILL_PROFILE_DIR) cands.push(path.join(process.env.SKILL_PROFILE_DIR, name, 'profile.json'));
    cands.push(path.resolve('profiles', name, 'profile.json'));
    cands.push(path.resolve('profiles', name + '.json'));
    cands.push(path.resolve(path.dirname(process.argv[1]), '..', 'profiles', name + '.json'));
  }
  return cands.find(p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
}
if (!args.ass) {
  add('WARN', 'V5', '字幕样式', '未提供 --ass，跳过字体规则校验');
} else if (!fs.existsSync(args.ass)) {
  add('FAIL', 'V5', '字幕样式', '找不到 ASS: ' + args.ass);
} else {
  const pfile = findProfile(args.profile);
  let want = null;
  if (pfile) {
    try { want = (JSON.parse(fs.readFileSync(pfile, 'utf8')).defaults || {}).subtitle || null; } catch (e) { /* ignore */ }
  }
  const lines = fs.readFileSync(args.ass, 'utf8').split(/\r?\n/);
  const styleLine = lines.find(l => /^Style:\s*MainSubtitle/i.test(l)) || lines.find(l => /^Style:/i.test(l));
  if (!styleLine) add('FAIL', 'V5', '字幕样式', 'ASS 里找不到 Style 行');
  else if (!want) add('WARN', 'V5', '字幕样式', 'profile 无 defaults.subtitle 权威值，无法比对（请补 profile）');
  else {
    const f = styleLine.replace(/^Style:\s*/, '').split(',').map(s => s.trim());
    const bad = [];
    const eqFont = s => String(s).replace(/\s/g, '').toLowerCase();
    if (want.font && eqFont(f[1]) !== eqFont(want.font)) bad.push(`字体「${f[1]}」≠「${want.font}」`);
    if (want.color) {
      const wc = String(want.color).replace('#', '').toUpperCase();
      const wantAss = '&H00' + wc.slice(4, 6) + wc.slice(2, 4) + wc.slice(0, 2);
      if (String(f[3]).toUpperCase() !== wantAss.toUpperCase()) bad.push(`颜色「${f[3]}」≠「${wantAss}」`);
    }
    if (want.italic != null && (+f[8] === 1 ? 1 : 0) !== (want.italic ? 1 : 0)) bad.push(`倾斜「${f[8]}」≠「${want.italic ? 1 : 0}」`);
    // ASS 的 Bold：-1 = 真粗体（会用字体自带粗面或合成粗体），0 = 常规。思源宋体开 -1 会"伪粗"，故锁 0。
    if (want.bold != null) {
      const boldOn = (+f[7] < 0 || +f[7] >= 1) ? 1 : 0;
      if (boldOn !== (want.bold ? 1 : 0)) bad.push(`粗体「${f[7]}」≠「${want.bold ? -1 : 0}」`);
    }
    if (want.shadow != null && (+f[17] || 0) !== +want.shadow) bad.push(`阴影「${f[17]}」≠「${want.shadow}」`);
    if (want.outline != null && (+f[16] || 0) !== +want.outline) bad.push(`描边「${f[16]}」≠「${want.outline}」`);
    if (!bad.length) add('PASS', 'V5', '字幕样式', `${f[1]} / ${f[3]} / 倾斜${f[8]} / 描边${f[16]} / 阴影${f[17]} 与 profile 一致`);
    else add('FAIL', 'V5', '字幕样式', '字体规则不符：' + bad.join('；'));
  }
}

// ---------- 输出 ----------
const fails = checks.filter(c => c.level === 'FAIL');
const warns = checks.filter(c => c.level === 'WARN');
const status = fails.length ? 'FAIL' : 'PASS';

const out = {
  generator: 'cut_verify', version: '1.0', at: new Date().toISOString(),
  asr: path.basename(args.asr), ass: args.ass ? path.basename(args.ass) : null, profile: args.profile || null,
  asrSha1: crypto.createHash('sha1').update(fs.readFileSync(args.asr)).digest('hex'),
  status, pass: checks.filter(c => c.level === 'PASS').length, warn: warns.length, fail: fails.length,
  stats: { utterances: utts.length, chars: N, duration: +W[N - 1].e.toFixed(2) },
  checks,
};
if (args.out) fs.writeFileSync(args.out, JSON.stringify(out, null, 1), 'utf8');

const ICON = { PASS: '[OK]  ', FAIL: '[FAIL]', WARN: '[warn]' };
console.log('');
console.log('成片反向校验 · cut_verify v1.0');
console.log('='.repeat(64));
for (const c of checks) console.log(ICON[c.level] + ' ' + (c.item + ' ').padEnd(14, ' ') + c.msg);
console.log('='.repeat(64));
console.log(`PASS ${out.pass} / WARN ${warns.length} / FAIL ${fails.length}  （${utts.length} 句 / ${N} 字 / ${out.stats.duration}s）`);
if (fails.length) {
  console.log('');
  console.log('>>> 阻断。成片里还存在上面这些残留，删干净再烧字幕。');
  process.exit(2);
}
console.log('');
console.log('>>> 成片干净，可以进动效/发布。');
process.exit(0);
