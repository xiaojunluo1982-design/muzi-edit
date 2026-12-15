#!/usr/bin/env node
/**
 * plan_cut_by_words.js —— 文本驱动定剪点（真人实拍线通用）
 * （muzi 剪辑内核 · 2026-10-15 从 某条片 v3 实战固化）
 * 🔴 唯一上游：muzi-edit/scripts/ 与 production-edition/scripts/ 的这份文件**必须逐字节一致**；
 *    改完一边立刻 `cp` 到另一边，跑 `muzi-edit/scripts/check_kernel_sync.js` 核 md5，
 *    只改一边就会悄悄分叉（2026-11-01 已分叉过一次，见 pitfalls 坑 12）。
 *
 * ⭐ 解决什么：手敲「秒数区间」的 KEEPS 有三个必踩的坑 ——
 *   ① 区间画粗 → 把「呃 / 嗯」这类口水词包进去（剪不干净）；
 *   ② 边界落在半个词组上 → 切掉「但是 / 发布到 / 帮我挑选出」这种半截话；
 *   ③ **气口加在段首**（seg.s = 句首 - pad）→ 段尾正好落在 ASR 的 word.end_time 上。
 *      而实测 **ASR 字级时间戳与真实音频有 0.05–0.38s 误差**（拿 silencedetect 对过：
 *      ASR 说 33.67 收声、实测静音 33.72；ASR 说 61.08 开口、实测 61.46）。
 *      段尾零余量 = 字尾的收音 / 换气被剃掉 → 听起来就是「正常的语气被剪了」。
 *
 * ⭐ 本脚本的规矩：
 *   · **逐字定界**：只删「整段连续的字」，保留区间一律由 `第 i 字起点 → 第 j 字终点` 生成，
 *     边界天生落在字缝上，不可能切进字里。
 *   · **气口加在段尾**：`seg.e = 末字 end + gap`。段尾多留 0.30–0.50s，字尾完整；
 *     句间静音长度 = 气口本身，一步到位，不再靠两段拼凑。
 *   · **长停顿断段**：相邻保留字之间静音 ≥ `--split-gap`（默认 0.60s）就断开成两段，
 *     否则长停顿会被吞进段内 —— 既不进气口计算，也会把字幕时间轴映射错。
 *
 * 用法：
 *   # ① 先看看有哪些候选（口水词 + 重复句块），人工确认后写 remove.json
 *   node plan_cut_by_words.js --in raw_asr.json --suggest
 *   # ② 出定剪点
 *   node plan_cut_by_words.js --in raw_asr.json --remove remove.json \
 *     --out-semantic semantic.json --out-segments segments.json --report cut_report.md
 *
 * remove.json 格式（闭区间字序号，来自 --suggest / 逐字表）：
 *   [{ "i": 144, "j": 144, "type": "filler", "why": "「呃」" },
 *    { "i": 90,  "j": 96,  "type": "falseStart", "why": "…下一句重说" }]
 *   也接受简写 [[90,96],[144,144]]
 *
 * 后续链路：build_join（吃 segments.json）→ trim_silence.py --speed <profile> --gap-min/--gap-max \
 *          --dump-keeps keeps.json → remap_asr_by_keeps.js --keeps keeps.json --segments segments.json \
 *          --semantic semantic.json → asr_to_ass.js → 烧字幕
 */
const fs = require('fs');
const path = require('path');

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith('--')) {
    const k = process.argv[i].slice(2);
    args[k] = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true;
  }
}
if (!args['in']) { console.error('ERR 缺 --in <raw_asr.json>'); process.exit(2); }

// ---- 参数 ----------------------------------------------------------------
const GAP_FACTOR = Number(args['gap-factor'] || 0.6);
const GAP_MIN = Number(args['gap-min'] || 0.30);
const GAP_MAX = Number(args['gap-max'] || 0.50);
const GAP_SAFE = Number(args['gap-safe'] || 0.10);
const SPLIT_GAP = Number(args['split-gap'] || 0.60);
const HEAD_LEAD = Number(args['head-lead'] || 0.75);   // trim_silence --edge 会把贴边 0.30s 再裁掉
const TAIL_LEAD = Number(args['tail-lead'] || 0.75);
const HEAD_PAD = Number(args['head-pad'] || 0.15);    // 非首段再向前抢一点，防字头被剃
const FILLERS = ['呃', '嗯', '额', '唔', '诶'];
const SUGGEST = !!args['suggest'];

// ---- 读逐字表 -------------------------------------------------------------
const raw = JSON.parse(fs.readFileSync(args['in'], 'utf8'));
const W = [];
for (const u of raw.result.utterances) {
  for (const w of (u.words || [])) {
    if (w.text.trim() === '') continue;
    W.push({ t: w.text, s: w.start_time / 1000, e: w.end_time / 1000 });
  }
}

// ---- 短语块（按 ≥0.25s 停顿切）------------------------------------------
const blocks = [];
let cur = null;
for (let k = 0; k < W.length; k++) {
  if (!cur || W[k].s - cur.e >= 0.25) { cur = { s: W[k].s, e: W[k].e, from: k, to: k, t: W[k].t }; blocks.push(cur); }
  else { cur.e = W[k].e; cur.to = k; cur.t += W[k].t; }
}

// ---- --suggest：候选（口水词 + 重复句块）----------------------------------
if (SUGGEST) {
  console.log('逐字 ' + W.length + ' 字 / 短语块 ' + blocks.length + ' 个\n');
  console.log('== A. 口水词候选（filler，**逐字**扫 —— 呃 常被 ASR 粘进下一个词，按块扫会漏）==');
  let nf = 0;
  for (let k = 0; k < W.length; k++) {
    const t = W[k].t.trim();
    if (t && FILLERS.includes(t)) {
      console.log(`  删 [${k}-${k}] ${W[k].s.toFixed(2)}-${W[k].e.toFixed(2)} 「${t}」`); nf++;
    }
  }
  if (!nf) console.log('  （无）');
  console.log('\n== B. 口误重来候选（falseStart：后一个块以前一个块开头/包含）==');
  let ns = 0;
  for (let a = 0; a < blocks.length; a++) {
    for (let b = a + 1; b < blocks.length && blocks[b].s - blocks[a].e < 6.0; b++) {
      const A = blocks[a].t, B = blocks[b].t;
      const head = A.slice(0, Math.min(3, A.length));
      if (B.startsWith(head) || (A.length >= 2 && B.includes(A)) || (/^[^，。]{2,4}$/.test(A) && B.includes(A))) {
        console.log(`  删 [${blocks[a].from}-${blocks[a].to}] ${blocks[a].s.toFixed(2)}「${A}」 → 保留 ${blocks[b].s.toFixed(2)}「${B}」`);
        ns++; break;
      }
    }
  }
  if (!ns) console.log('  （无）');
  console.log('\n== C. 逐字表（写 remove.json 用）==');
  blocks.forEach((b, i) => console.log(`  #${String(i).padStart(2)} [${String(b.from).padStart(3)}-${String(b.to).padStart(3)}] ${b.s.toFixed(2)}-${b.e.toFixed(2)} 「${b.t}」`));
  process.exit(0);
}

for (const k of ['remove', 'out-semantic', 'out-segments']) {
  if (!args[k]) { console.error('ERR 缺 --' + k); process.exit(2); }
}

// ---- 删除清单 -------------------------------------------------------------
let rm = JSON.parse(fs.readFileSync(args['remove'], 'utf8'));
rm = rm.map((r) => Array.isArray(r) ? { i: r[0], j: r[1], type: 'manual', why: '' } : r);
const removed = new Array(W.length).fill(null);
for (const r of rm) for (let k = r.i; k <= r.j; k++) removed[k] = r;

// ---- 保留区间 -------------------------------------------------------------
const spans = [];
let c2 = null;
for (let k = 0; k < W.length; k++) {
  if (removed[k]) { c2 = null; continue; }
  if (!c2 || W[k].s - c2.e >= SPLIT_GAP) { c2 = { s: W[k].s, e: W[k].e, from: k, to: k }; spans.push(c2); }
  else { c2.e = W[k].e; c2.to = k; }
}

// ---- 段 + 段尾气口 --------------------------------------------------------
const segs = spans.map((g, i) => {
  const last = i === spans.length - 1;
  let gap = TAIL_LEAD, avail = null;
  if (!last) {
    avail = spans[i + 1].s - g.e;
    gap = +Math.max(0, Math.min(Math.max(avail * GAP_FACTOR, GAP_MIN), GAP_MAX, avail - GAP_SAFE)).toFixed(3);
    // 🔴 2026-11-09 修（r177 / sample_clip 踩到）：段尾气口别跨进「被删的字」。
    //   原逻辑 avail 只看「下一个保留段起点」，中间隔着的删字全不算 —— 删完「你们天生就」
    //   段尾照样垫 0.50s，把「你们」的音频兜了回来，成片就成了「你们你们最知道」；
    //   同理出过「AIAI」「去延去延伸出」「如果如果说」，全是 cut_verify V1 才发现的。
    //   ⇒ 气口上限再夹一道「紧邻的下一个字（哪怕是要删的）离这段结尾还有多远」。
    const nxtW = W[g.to + 1];
    if (nxtW && removed[g.to + 1]) {
      const room = +Math.max(0, nxtW.s - g.e - 0.05).toFixed(3);
      if (room < gap) gap = room;
    }
  }
  return {
    s: +(i === 0 ? Math.max(0, g.s - HEAD_LEAD) : g.s).toFixed(3),
    e: +(g.e + gap).toFixed(3),
    gap,
    raw: [+g.s.toFixed(3), +g.e.toFixed(3)],
    avail: avail == null ? null : +avail.toFixed(3),
  };
});

const semantic = spans.map((g) => [+g.s.toFixed(3), +g.e.toFixed(3)]);

// ---- 段首余量：别把字头剃掉（2026-11-09 新增）------------------------------
// 起因（r177 / sample_clip）：切点原样落在 ASR 给的 word.start_time 上，而 ASR 起点普遍
//   **晚于真实起音 0.05–0.38s**（文件头早已写明，此前只给第 0 段加了 HEAD_LEAD）。
//   实测后果：连跑三版成片，"对他们来说"→"他们来说"、"已经见顶了"→"已经见顶"，
//   三次独立 ASR 都听不到那个「对」和「了」= 音频真的被剃了，不是 ASR 漏听。
// ⇒ 非首段也向前抢 --head-pad（默认 0.15s），但夹两道硬边界：
//   ① 不早于上一个字（哪怕是被删的字）的结尾 +0.06 —— 免得把删掉的话又叼回来；
//   ② 不与上一段的 e 重叠 —— 免得同一句话在接缝处说两遍。
for (let i = 1; i < segs.length; i++) {
  const g = spans[i];
  const prevW = W[g.from - 1];
  let s = g.s - HEAD_PAD;
  if (prevW) s = Math.max(s, prevW.e + 0.06);
  s = Math.max(s, segs[i - 1].e + 0.02);
  segs[i].s = +Math.min(s, g.e - 0.05).toFixed(3);
}

// ---- 出片前自检：keep-list 必须全在保留文本里（2026-11-09 新增）------------
// 起因（r177 / sample_clip）：remove.json 的索引按「含空格 token 的扁平数组」写，
//   而本脚本内部 W 是**过滤掉空格**的纯字数组 → 索引整体偏移 6~10 位，
//   删掉的成了正文、重复句原样留着；一路跑到 build_join + trim_silence 共 15 分钟，
//   最后才被 cut_verify 的 V4 抓出来。
// ⇒ 剪点一出来就在**文本层**核要点：缺一条立刻退出，不写 segments、不进 ffmpeg。
//   传 --keep-list keep.json（格式同 cut_verify：数组 或 {keep:[]}）。
if (args['keep-list']) {
  const norm = (s) => String(s).replace(/[^\u4e00-\u9fa5a-zA-Z0-9%]/g, '').toLowerCase();
  const klRaw = JSON.parse(fs.readFileSync(args['keep-list'], 'utf8'));
  const kl = (Array.isArray(klRaw) ? klRaw : (klRaw.keep || [])).map((x) => (typeof x === 'string' ? x : x.text));
  const keptText = W.filter((w, idx) => !removed[idx]).map((w) => w.t).join('');
  const miss = kl.filter((x) => !norm(keptText).includes(norm(x)));
  console.log('保留文本预览：' + keptText.slice(0, 80) + '…');
  if (miss.length) {
    console.error('\nFAIL 要点缺失 ' + miss.length + '/' + kl.length + ' 条 —— 剪点删错位置了，别往下走：');
    for (const m of miss) console.error('   「' + m + '」');
    console.error('\n多半是 remove.json 的 i/j 用了「含空格」的扁平索引。' +
      '本脚本按 --suggest 打印的逐字表编号（已过滤空格）计，核对后重跑。');
    console.error('保留全文（自查用）：\n' + keptText);
    process.exit(2);
  }
  console.log('要点自检 PASS：' + kl.length + ' 条全部在保留文本里');
}

fs.writeFileSync(args['out-semantic'], JSON.stringify(semantic, null, 1), 'utf8');
fs.writeFileSync(args['out-segments'], JSON.stringify(segs, null, 1), 'utf8');

// ---- 机器指纹（2026-11-01 新增 · 防「segments 被手改」）--------------------
// 起因：sample_clip 剪了 4 版才过闸门，前 3 版是手敲/口述切点写回的 segments，
//   闸门只能看到「有 segments 文件」，看不到「这份 segments 是不是脚本出的」。
// ⇒ 脚本落一个旁路文件 cut_plan_meta.json 记来源 + segments 的 md5；
//   下游预检 H1 拿 md5 比对，对不上就是手改过 → FAIL。
//   ⚠️ 故意不改 segments 的格式：build_join / remap 等下游吃的是纯数组，动格式会连带全炸。
{
  const crypto = require('crypto');
  const md5 = (p) => crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
  const segPath = path.resolve(args['out-segments']);
  const meta = {
    _source: 'plan_cut_by_words',
    _engine: path.basename(path.resolve(__dirname, '..')),
    _generatedAt: new Date().toISOString(),
    _segmentsFile: path.basename(segPath),
    _segmentsMd5: md5(segPath),
    _asrIn: path.resolve(args['in']),
    _asrMd5: md5(path.resolve(args['in'])),
    _removeIn: path.resolve(args['remove']),
    _segCount: segs.length,
    _wordsTotal: W.length,
    _wordsKept: W.length - removed.filter(Boolean).length,
    _wordsRemoved: removed.filter(Boolean).length,
    _removeItems: rm.length,
    _params: {
      gapFactor: GAP_FACTOR, gapMin: GAP_MIN, gapMax: GAP_MAX,
      gapSafe: GAP_SAFE, splitGap: SPLIT_GAP, headLead: HEAD_LEAD, tailLead: TAIL_LEAD,
    },
  };
  const metaPath = path.join(path.dirname(segPath), 'cut_plan_meta.json');
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
  console.log('指纹 → ' + metaPath + '（segments md5 ' + meta._segmentsMd5.slice(0, 12) + '…）');
}

// ---- 对照表 --------------------------------------------------------------
if (args['report']) {
  const L = ['# 定剪点对照表（文本驱动 / 逐字定界）', '',
    `逐字 ${W.length} 字 → 保留 ${W.length - removed.filter(Boolean).length} / 删 ${removed.filter(Boolean).length}`, '',
    '## 一、删掉的', '', '| 类型 | 时间 | 文字 | 依据 |', '|---|---|---|---|'];
  for (const r of rm) L.push(`| ${r.type} | ${W[r.i].s.toFixed(2)}–${W[r.j].e.toFixed(2)} | ${W.slice(r.i, r.j + 1).map((w) => w.t).join('')} | ${r.why || ''} |`);
  L.push('', '## 二、保留的（气口在本段尾部）', '', '| # | 区间 | 段尾气口 | 原停顿 | 文字 |', '|---|---|---|---|---|');
  segs.forEach((g, i) => {
    const txt = W.slice(spans[i].from, spans[i].to + 1).map((w) => w.t).join('');
    L.push(`| ${String(i).padStart(2)} | ${g.raw[0].toFixed(2)}–${g.raw[1].toFixed(2)} | ${i === segs.length - 1 ? '(片尾)' : '+' + g.gap.toFixed(2)} | ${g.avail == null ? '—' : g.avail.toFixed(2)} | ${txt} |`);
  });
  const speech = spans.reduce((a, g) => a + (g.e - g.s), 0);
  const gapTotal = segs.slice(0, -1).reduce((a, g) => a + g.gap, 0);
  L.push('', `合计：语音 ${speech.toFixed(2)}s + 气口 ${gapTotal.toFixed(2)}s = 拼接 ${(speech + gapTotal).toFixed(2)}s`);
  fs.writeFileSync(args['report'], L.join('\n'), 'utf8');
}

const speech = spans.reduce((a, g) => a + (g.e - g.s), 0);
const gapTotal = segs.slice(0, -1).reduce((a, g) => a + g.gap, 0);
console.log(`段数 ${segs.length}｜保留 ${W.length - removed.filter(Boolean).length} 字 / 删 ${removed.filter(Boolean).length} 字`);
console.log(`语音 ${speech.toFixed(2)}s + 气口 ${gapTotal.toFixed(2)}s = 拼接 ${(speech + gapTotal).toFixed(2)}s`);
console.log('气口序列：' + segs.slice(0, -1).map((g) => g.gap.toFixed(2)).join(' '));
