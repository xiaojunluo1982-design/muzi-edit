#!/usr/bin/env node
/**
 * plan_director.js —— 导演层编排器 v1.2（2026-11-01）
 *
 * 解决什么：原来「动效」只有一层漂浮动效，关键词靠人挑，人物永远全屏。
 * 主理人要求的是**内容驱动的画面导演**：
 *   剪完 → 通读口播文案 → 判断哪一句值得「上画面」→ 有画面的段落人物缩成圆窗/圆角方形
 *   → 没画面的段落人物还原全屏；需要证据的地方直接上素材（客户好评 / 后台截图 / 录屏）。
 *
 * 用法：
 *   node scripts/plan_director.js --asr final_asr.json --body body.mp4 --out director_plan.json
 *   node scripts/plan_director.js --asr final_asr.json --duration 98.45 --dry
 *   node scripts/plan_director.js ... --coverage 0.6 --max-assets 3 --line private-domain
 *
 * ── 设计取舍（改之前先读）────────────────────────────────────────
 * ① **规则引擎而不是大模型**：这条链要无人值守跑（凌晨/整点定时），调 LLM 会引入超时、限流、
 *    格式漂移三种失败。规则引擎给的是「下限」，agent 可按 schema 修订 plan，由 validate 兜住。
 * ② 输出**全片连续 timeline**而不是零散 beats —— 「人物什么时候缩、什么时候还原」必须无空档覆盖。
 * ③ 识别单位是**语义块**不是单句：口播天然跨句（「你说不回吧对客户不尊重 / 你说回吧那很多时间
 *    确实就消耗」），按单句匹配抓不到对比和并列。
 * ④ 素材只从**已登记产品线**取，命中不了就不插，绝不硬凑；同一素材全片只用一次。
 *
 * ── v1.0 → v1.2 修掉的六处（都是实跑踩出来的，别退回去）─────────────
 *  q1 「百分之六七十」→ cnToNum 返回 0 被丢弃（中文口语区间没处理）→ 现在解析成 60–70%
 *  q2 clean() 把「吧」当口水词删掉 → 「你说不回吧…你说回吧…」对比句式失配 → 只删句首填充词
 *  q3 「持续」「主动」这种泛词挂在自动跟进目录上 → 讲「持续生产内容」也配了跟进截图 → 泛词剔除
 *  q4 候选按分数纯贪心 → 素材把额度吃光、关键序数镜头被挤掉 → 改为**按类型配额**
 *  q5 「包括图文小红书公众号」切不出并列 → 加平台名词表二次切分
 *  q6 同一素材在多个块反复命中 → 全片去重
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 ? argv[i + 1] : d;
};
const has = (k) => argv.includes('--' + k);

const FPS = 30;

// ---------- 参数 ----------
const asrPath = arg('asr');
const bodyPath = arg('body');
const outPath = arg('out', 'director_plan.json');
const assetRoot = arg('assets', './assets');
const line = arg('line', 'private-domain');
const maxAssets = Number(arg('max-assets', 3));
const coverageTarget = Number(arg('coverage', 0.58));
const minBeat = Number(arg('min-beat', 2.2));
const maxBeat = Number(arg('max-beat', 6.5));
const assetGap = Number(arg('asset-gap', 22));
const dry = has('dry');

if (!asrPath) {
  console.error('用法: node scripts/plan_director.js --asr <成片ASR.json> --body <无字幕成片.mp4> --out director_plan.json');
  console.error('      （--body 可换成 --duration <秒>）');
  process.exit(2);
}

// ---------- 时长 ----------
let duration = Number(arg('duration', 0));
if (!duration && bodyPath) {
  const ffprobe = process.env.FFPROBE || 'ffprobe';
  const r = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', bodyPath], {
    encoding: 'utf8',
  });
  if (r.status === 0) duration = Number(String(r.stdout).trim());
}
if (!duration || !Number.isFinite(duration)) {
  console.error('FAIL 拿不到成片时长：请传 --duration <秒>，或确保 ffprobe 可用');
  process.exit(1);
}

// ---------- ASR 归一 ----------
function loadUtterances(p) {
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  let arr = [];
  if (Array.isArray(j)) arr = j;
  else if (j.result && Array.isArray(j.result.utterances)) arr = j.result.utterances;
  else if (Array.isArray(j.utterances)) arr = j.utterances;
  if (!arr.length) throw new Error('ASR 里没有 utterances：' + p);

  return arr
    .map((u) => {
      const s = u.start != null ? Number(u.start) : u.start_time != null ? Number(u.start_time) / 1000 : Number(u.startTime) / 1000;
      const e = u.end != null ? Number(u.end) : u.end_time != null ? Number(u.end_time) / 1000 : Number(u.endTime) / 1000;
      return {
        s: Number.isFinite(s) ? +s.toFixed(3) : 0,
        e: Number.isFinite(e) && e > s ? +e.toFixed(3) : (Number.isFinite(s) ? s : 0) + 1,
        text: String(u.text || '').replace(/\s+/g, ''),
      };
    })
    .filter((u) => u.text.length > 0)
    .sort((a, b) => a.s - b.s);
}

const utts = loadUtterances(asrPath);
console.log(`ASR ${utts.length} 句，覆盖 ${utts[0].s.toFixed(2)}–${utts[utts.length - 1].e.toFixed(2)}s；成片 ${duration.toFixed(2)}s`);

// ---------- 素材索引 ----------
const LINE_DIRS = {
  'private-domain': ['客户好评', '聊天截图', '自动跟进', '朋友圈评论', '录屏', '品牌物料'],
  'content-line': ['内容生产线素材'],
};
/**
 * 目录 → 业务线索词。
 * 🔴 只放**实质业务词**：q3 教训 —— 把「持续」「主动」这种动词挂上去，
 *    讲「持续生产内容」也会命中「自动跟进」目录，配出毫无关系的截图。
 */
const DIR_HINTS = {
  客户好评: ['好评', '客户说', '客户反馈', '反馈', '效果', '背书', '满意度', '评价', '真实', '夸'],
  聊天截图: ['截图', '后台', '看得到', '看得见', '对话', '界面', '记录'],
  自动跟进: ['跟进', '回访', '沉默客户', '唤醒', '触达', '不回复', '没回', '跟进计划', '客户跟进'],
  朋友圈评论: ['朋友圈', '评论', '点赞', '互动', '发圈'],
  录屏: ['录屏', '演示', '跑起来', '多微信', '自动执行', '在线'],
  内容生产线素材: ['生产线', '写文案', '出选题', '选题', '多平台', '数据回收', '报表', '公众号发布', '小红书发布'],
  品牌物料: ['二维码', '扫码'],
};
const IMG_EXT = /\.(jpe?g|png|webp)$/i;
const VID_EXT = /\.(mp4|mov|m4v)$/i;

function walkAssets(dir, acc) {
  let ents = [];
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return acc;
  }
  for (const d of ents) {
    const fp = path.join(dir, d.name);
    if (d.isDirectory()) walkAssets(fp, acc);
    else if (IMG_EXT.test(d.name) || VID_EXT.test(d.name)) acc.push(fp);
  }
  return acc;
}

function nameTags(file) {
  const base = path.basename(file).replace(/\.[^.]+$/, '');
  const segs = base.split(/[-_·、\s]+/).map((x) => x.trim()).filter((x) => x.length >= 2 && !/^\d+$/.test(x));
  const extra = [];
  for (const s of segs) if (s.length >= 6) for (let i = 0; i + 4 <= s.length; i++) extra.push(s.slice(i, i + 4));
  return [...new Set(segs.concat(extra))];
}

function buildAssetIndex() {
  const dirs = LINE_DIRS[line] || LINE_DIRS['private-domain'];
  const out = [];
  for (const dn of dirs) {
    const abs = path.join(assetRoot, dn);
    for (const f of walkAssets(abs, [])) {
      const ext = path.extname(f);
      out.push({
        dir: dn,
        abs: f,
        rel: path.relative(assetRoot, f).split(path.sep).join('/'),
        kind: IMG_EXT.test(ext) ? 'image' : 'video',
        nameTags: nameTags(f),
        dirHints: DIR_HINTS[dn] || [],
      });
    }
  }
  return out;
}

const assets = buildAssetIndex();
console.log(`素材索引 ${assets.length} 条（产品线 ${line}）：` + (LINE_DIRS[line] || []).join(' / '));

// ---------- 语义块切分 ----------
const LINKER = /^(包括|因为|所以|但是|然后|那|而且|甚至|比如|还有|要么|就是|而|如果|其实|不过|结果|最后|第一|第二|第三|首先|其次)/;

function clusterUtterances(list) {
  const blocks = [];
  let cur = null;
  for (const u of list) {
    if (!cur) {
      cur = { s: u.s, e: u.e, parts: [u] };
      continue;
    }
    const gap = u.s - cur.e;
    const mergedDur = u.e - cur.s;
    const curLen = cur.parts.reduce((n, p) => n + p.text.length, 0);
    if (gap < 0.45 && mergedDur <= 9.0 && (LINKER.test(u.text) || curLen <= 26)) {
      cur.e = u.e;
      cur.parts.push(u);
    } else {
      blocks.push(cur);
      cur = { s: u.s, e: u.e, parts: [u] };
    }
  }
  if (cur) blocks.push(cur);
  return blocks.map((b) => ({ ...b, text: b.parts.map((p) => p.text).join('，'), dur: b.e - b.s }));
}

const blocks = clusterUtterances(utts);
console.log(`语义块 ${blocks.length} 个（平均 ${(blocks.reduce((s, b) => s + b.dur, 0) / blocks.length).toFixed(1)}s）`);

// ---------- 文本清洗 ----------
/**
 * q2：只删**句首**填充词 + 句中语气助词，**保留「吧」**。
 * 「你说不回吧…你说回吧…」的「吧」是句式结构词，删了就认不出对比。
 */
const HEAD_FILLER = /^(那么|然后|所以说|就是说|其实|我觉得|在我看来|你看|然后呢|那|啊|嗯|呃)/;
const SOFT_FILLER = /(啊|呢|嘛|哈|嗯|呃)/g;

function clean(t) {
  let s = String(t).replace(/\s+/g, '');
  let guard = 0;
  while (HEAD_FILLER.test(s) && guard++ < 4) s = s.replace(HEAD_FILLER, '');
  return s.replace(SOFT_FILLER, '').replace(/[「」""''（）()]/g, '').replace(/，{2,}/g, '，').replace(/^[，,、]+/, '').trim();
}

const BIZ = ['内容', '客户', '销售', '客服', '跟进', '人力', '效率', '问题', '产品', '服务', '时间', '老板', '企业', 'AI', 'ai', '环节', '切入', '场景', '成本', '价值', '数据', '流程', '成交', '沟通', '复盘', '团队'];
const PLATFORMS = ['短视频', '图文', '小红书', '公众号', '视频号', '抖音', 'GEO', 'gu文', '文章', '朋友圈', '直播', '知乎', '头条', '百家号', '报表', '工作台'];
const VERBS = ['解答', '回答', '处理', '跟进', '生产', '发布', '沟通', '成交', '切', '省', '花', '做', '干', '用', '找', '占', '解决', '提升', '降低', '传播', '整理', '管理'];
const DANGLE = /(的|了|是|在|把|和|跟|就|都|还|会|要|能|有|个|这|那|我们|你|我|可能|等等|非常|各种|甚至|因为|所以|如果|但是)$/;

/**
 * 滑动窗口取「信息最密」的连续片段。
 * 为什么需要它：口播没有标点（ASR 出来的逗号经常整段只有一个），
 * 按子句挑会拿到「因为在实际的工作场景当中我们」这种又长又空的句子。
 * 窗口打分 = 业务词命中 + 是否以业务词开头 + 结尾不悬空 + 含动词。
 */
function windowPhrase(t, maxLen) {
  const s = clean(t).replace(/[，,。！？、；;：:]/g, '');
  if (s.length <= maxLen) return s.replace(DANGLE, '');
  let best = { text: '', score: -1e9 };
  for (let i = 0; i + maxLen <= s.length; i++) {
    const w = s.slice(i, i + maxLen);
    let sc = 0;
    for (const b of BIZ) if (w.includes(b)) sc += 2;
    for (const v of VERBS) if (w.includes(v)) sc += 1.5;
    if (BIZ.some((b) => w.startsWith(b))) sc += 2.5;
    if (VERBS.some((v) => w.startsWith(v))) sc += 1;
    if (!DANGLE.test(w)) sc += 2;
    if (/^[，,、]/.test(w)) sc -= 2;
    if (sc > best.score) best = { text: w, score: sc };
  }
  return best.text.replace(DANGLE, '').replace(/^[的了是和跟就都还]/g, '');
}

/** 关键词浓缩：先挑子句，挑不出来再用滑动窗口（v1.0 的机械截断切出过半句） */
function condense(t, maxLen = 16) {
  const s0 = clean(t);
  const clauses = s0.split(/[，,。！？、；;：:]/).map((x) => x.trim()).filter((x) => x.length >= 3);

  let best = '';
  let bestScore = -1e9;
  for (const c of clauses) {
    let sc = 0;
    if (c.length >= 4 && c.length <= maxLen) sc += 4;
    else if (c.length > maxLen) sc -= 3;
    else sc -= 1;
    if (/[0-9]/.test(c)) sc += 2;
    for (const w of BIZ) if (c.includes(w)) sc += 1.5;
    // 悬空结尾（「…就是我们」「…一点就」）直接重罚，这是可读性最大的杀手
    if (DANGLE.test(c)) sc -= 9;
    if (/(怎么样|怎么|如何|什么|哪些)/.test(c)) sc += 1;
    if (sc > bestScore) {
      bestScore = sc;
      best = c;
    }
  }

  if (!best || bestScore < 0) return windowPhrase(s0, maxLen);

  if (best.length > maxLen + 2) best = cutSmart(best, maxLen + 2, maxLen + 4);
  best = best.replace(/[，,、；;：:。！？]$/, '');
  return DANGLE.test(best) ? windowPhrase(s0, maxLen) : best;
}

/**
 * 截断到不超过 maxHard 字，且**不切在词中间、不停在悬空虚词上**（v1.3）。
 * 为什么另写一个：v1.2 用 slice(0, maxLen) 硬切，实测切出过
 *    「要么就是在同样人力下帮我们去干更多的事」→「人力下帮我们去干更多的事」（把「下降」拦腰砍断）
 *    「第一个就是去思考怎么样用 AI 帮我们去持续」→ 结尾悬「持续」无宾语。
 * 规则：候选断点从 want 往后找，第一个「末字不是虚词/助词」的位置就是断点；
 *       往后最多 maxHard 字；都不行再往回找一个不悬空的；实在没有才硬切。
 */
const TAIL_NEED_MORE =
  /(把|被|对|从|向|为|在|和|与|就|都|也|还|很|更|最|不|没|要|有|给|了|的|地|得|上|下|起|过|来|去|说|做|让|使|并|且|或|而|因|如|但|是|会|能|个|这|那|么|着|将|已|把)$/;

function cutSmart(s, want, maxHard) {
  const lim = Math.min(maxHard, s.length);
  for (let p = want; p <= lim; p++) {
    if (!TAIL_NEED_MORE.test(s.slice(0, p))) return s.slice(0, p);
  }
  for (let p = Math.min(want, s.length) - 1; p >= Math.max(6, want - 5); p--) {
    if (!TAIL_NEED_MORE.test(s.slice(0, p))) return s.slice(0, p);
  }
  return s.slice(0, Math.min(want, s.length));
}

// ---------- 识别器 ----------
const CN = '一二三四五六七八九十两';
const CN_MAP = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 半: 0.5 };

function cnToNum(s) {
  if (/^\d+$/.test(s)) return Number(s);
  if (s.length === 1) return CN_MAP[s] || 0;
  const tens = /^十([一二三四五六七八九])$/.exec(s);
  if (tens) return 10 + CN_MAP[tens[1]];
  const ty = /^([一二三四五六七八九])十([一二三四五六七八九])?$/.exec(s);
  if (ty) return CN_MAP[ty[1]] * 10 + (ty[2] ? CN_MAP[ty[2]] : 0);
  const bai = /^([一二三四五六七八九])百$/.exec(s);
  if (bai) return CN_MAP[bai[1]] * 100;
  const wan = /^([一二三四五六七八九])万$/.exec(s);
  if (wan) return CN_MAP[wan[1]] * 10000;
  return 0;
}

/**
 * q1：中文口语区间。口播里不说「65%」，说「百分之六七十」「六七成」。
 *   X十Y 且 Y = X+1 → 区间 [X0, Y0]；否则按具体数解析。
 */
function cnRange(s) {
  if (/^\d+$/.test(s)) return { a: Number(s), b: null };
  // ① 口语区间「六七 十」= 60–70（注意字序：两个位数字在前，「十」在末尾）
  let m = /^([一二三四五六七八九])([一二三四五六七八九])十$/.exec(s);
  if (m) {
    const a = CN_MAP[m[1]] * 10;
    const b = CN_MAP[m[2]] * 10;
    if (a > 0 && b > a) return { a, b };
  }
  // ② 具体数「六十七」= 67
  m = /^([一二三四五六七八九])十([一二三四五六七八九])$/.exec(s);
  if (m) return { a: CN_MAP[m[1]] * 10 + CN_MAP[m[2]], b: null };
  // ③ 「六十」= 60
  m = /^([一二三四五六七八九])十$/.exec(s);
  if (m) return { a: CN_MAP[m[1]] * 10, b: null };
  // ④ 「七十八」这类带百的
  m = /^([一二三四五六七八九])百([一二三四五六七八九]?)十?([一二三四五六七八九]?)$/.exec(s);
  if (m) {
    const a = CN_MAP[m[1]] * 100 + (m[2] ? CN_MAP[m[2]] * 10 : 0) + (m[3] ? CN_MAP[m[3]] : 0);
    return { a, b: null };
  }
  return { a: cnToNum(s), b: null };
}

/**
 * 数字点。
 * 「个」不算数字量词 —— 「第一个」是序数不是数量（v1.0 出过「一个 · 用AI帮我们解决内容问题」的废镜头）。
 */
function findNumbers(t) {
  const out = [];
  let m;

  let re = /百分之([0-9]+|[一二三四五六七八九十两]+)(?:\s*(?:到|至|-|~)\s*([0-9]+|[一二三四五六七八九十两]+))?/g;
  while ((m = re.exec(t))) {
    const r = cnRange(m[1]);
    const b = m[2] ? cnRange(m[2]).a : r.b;
    if (r.a > 0) out.push({ value: b ? `${r.a}–${b}%` : `${r.a}%`, num: r.a, kind: 'percent', label: '百分之' + m[1] });
  }

  re = new RegExp(`([${CN}0-9]{1,3})\\s*成(?![本为立功长])`, 'g');
  while ((m = re.exec(t))) {
    if (/^[0-9]+$/.test(m[1])) continue;
    const r = cnRange(m[1]);
    if (r.b) out.push({ value: `${r.a}–${r.b}%`, num: r.a, kind: 'percent', label: m[1] + '成' });
    else if (r.a > 0 && r.a <= 10) out.push({ value: `${r.a * 10}%`, num: r.a * 10, kind: 'percent', label: m[1] + '成' });
  }

  re = /(\d+(?:\.\d+)?)\s*(%|倍|万|千|天|小时|分钟|秒|块|元|年|个月)/g;
  while ((m = re.exec(t))) out.push({ value: m[1] + m[2], num: Number(m[1]), kind: m[2], label: m[0] });

  re = new RegExp(`([${CN}]+)\\s*(倍|万|千|天|小时|分钟|年|个月)`, 'g');
  while ((m = re.exec(t))) {
    const a = cnToNum(m[1]);
    if (a > 0) out.push({ value: `${a}${m[2]}`, num: a, kind: m[2], label: m[0] });
  }

  const seen = new Set();
  return out
    .sort((a, b) => b.num - a.num)
    .filter((x) => {
      if (seen.has(x.value)) return false;
      seen.add(x.value);
      return true;
    });
}

/** 序数点：第一个切入点 / 第二点 → 出「01 / 02」序号卡 */
function findOrdinal(t) {
  const m = new RegExp(`第([${CN}0-9])[个点条]`).exec(t);
  if (!m) return null;
  const n = cnToNum(m[1]);
  if (!n || n > 9) return null;
  return { n };
}

/** 并列点：显式序数 / 顿号列举 / 「包括A、B、C」 */
function findList(t) {
  const s = clean(t);

  const ordRe = new RegExp(`(第[${CN}0-9][个点条]|首先|其次|然后|最后|一是|二是|三是)`, 'g');
  const hits = [];
  let m;
  while ((m = ordRe.exec(s))) hits.push({ word: m[0], at: m.index });
  if (hits.length >= 2) {
    const items = [];
    for (let i = 0; i < hits.length; i++) {
      const from = hits[i].at + hits[i].word.length;
      const to = i + 1 < hits.length ? hits[i + 1].at : s.length;
      const seg = s.slice(from, to).replace(/^[，,、：:。！？\s]+/, '').replace(/[，,、。！？\s]+$/, '');
      if (seg.length >= 2) items.push(condense(seg, 12));
    }
    if (items.length >= 2) return { items: items.slice(0, 4), kind: 'ordinal' };
  }

  // q5：按「包括 / 以及 / 甚至 / 顿号 / 逗号」切，再对每项按平台名词二次切
  const raw = s
    .replace(/^(包括|比如|例如|像是|无论是|还有)/, '')
    .split(/[、；;，,]|包括|以及|甚至|还有|和(?=[\u4e00-\u9fa5]{2,})/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2);

  const items = [];
  for (const it of raw) {
    const pf = PLATFORMS.filter((p) => it.includes(p));
    if (pf.length >= 2) {
      let rest = it;
      for (const p of pf) rest = rest.replace(p, '|' + p);
      items.push(...rest.split('|').filter((x) => x.length >= 2));
    } else {
      items.push(it);
    }
  }

  // 垃圾项过滤：「等等 / 非常多 / 五花八门 / 也是」出现在项里，说明切错了语义边界，
  // 这种项上画面观众只会觉得莫名其妙（实测：「生产流程的优化各种 / 报表 / 工作台整理等等非常多」）
  const JUNK = /(等等|非常多|五花八门|也是|很多|各种|一些|包括|之类的)/;
  const good = items
    .map((x) => x.replace(/^[，,、]+|[，,、]+$/g, ''))
    .filter((x) => x.length >= 2 && x.length <= 12 && !JUNK.test(x));
  if (good.length >= 3 && good.length <= 5) {
    return { items: good.slice(0, 4), kind: 'enum' };
  }
  return null;
}

/** 对比点 */
function findCompare(t) {
  const s = clean(t);
  const pats = [
    { re: /不是(.{2,18}?)[，,]?(?:而是|其实是|可是|是)(.{2,22})/, kind: 'not-but' },
    { re: /(?:以前|过去|原来)(.{2,18}?)[，,](?:现在|如今)(.{2,22})/, kind: 'then-now' },
    // 「你说不回吧…对客户不尊重，你说回吧…消耗时间」—— 依赖 clean 保留「吧」
    { re: /(?:你说)?([^，,]{2,14}?吧)[，,]?[^，,]{0,8}(?:对|不|太)[^，,]{1,12}[，,]\s*(?:你说)?([^，,]{2,14}?吧)/, kind: 'both-ways' },
    { re: /要么(.{2,16}?)\s*[，,]?\s*要么(.{2,18})/, kind: 'either' },
    { re: /(.{2,14}?)(?:不行|没用|不现实|不划算)[，,]\s*(.{2,14}?)(?:才行|才可以|才划算)/, kind: 'neg-pos' },
  ];
  for (const p of pats) {
    const m = s.match(p.re);
    if (m) {
      const left = condense(m[1], 12);
      const right = condense(m[2], 12);
      if (left && right && left !== right) return { left, right, kind: p.kind };
    }
  }
  return null;
}

/** 金句：短、断言强 */
function isQuote(t) {
  const s = clean(t).replace(/[，,。！？、\s]/g, '');
  if (s.length < 6 || s.length > 24) return false;
  if (/^(那么|然后|所以|就是|你看|对吧|这个|那个)/.test(s)) return false;
  return /(就是|才是|永远|一定|根本|从来|本质|说白了|记住|核心|唯一|必须|不要|别|刚需)/.test(s);
}

/** CTA */
function findCta(t) {
  const s = clean(t);
  const m = /(评论区|留言|私信|扣|打)\s*([0-9a-zA-Z一二三四五六七八九]{1,6})?/.exec(s);
  if (!m) return null;
  const kw = m[2] || null;
  // 取「评论区/留言」附近的话，避免拿到长句首
  const idx = s.search(/评论区|留言|私信|扣|打\s*[0-9a-zA-Z一二三四五六七八九]/);
  let text = idx > 0 ? s.slice(Math.max(0, idx - 6)) : s;
  text = text.length > 18 ? text.slice(0, 18) : text;
  return { keyword: kw, text };
}

/** 素材点（同一素材全片只用一次 —— q6） */
const usedAssets = new Set();
function findAsset(t) {
  const s = clean(t);
  let best = null;
  for (const a of assets) {
    if (usedAssets.has(a.rel)) continue;
    let score = 0;
    const hits = [];
    for (const tag of a.nameTags) {
      if (tag.length >= 3 && s.includes(tag)) {
        score += 3;
        hits.push(tag);
      }
    }
    for (const h of a.dirHints) {
      if (s.includes(h)) {
        score += 3;
        hits.push(h);
      }
    }
    if (score > 0 && (!best || score > best.score)) best = { asset: a, score, tags: [...new Set(hits)] };
  }
  if (best && best.score >= 3) return best;
  return null;
}

// ---------- 逐块识别 ----------
const candidates = [];
for (let i = 0; i < blocks.length; i++) {
  const b = blocks[i];
  if (b.dur < 1.4) continue;

  const text = b.text;
  const nums = findNumbers(text);
  const ord = findOrdinal(text);
  const list = findList(text);
  const cmp = findCompare(text);
  const isLast = i >= blocks.length - 2;
  const cta = isLast ? findCta(text) : null;
  const asset = findAsset(text);

  let type = null;
  let payload = {};
  let score = 0;

  // 优先级：CTA > 素材 > 对比 > 数字 > 并列 > 序数 > 金句 > 关键词
  // 越能被「看见」的越该占主画面；纯文字关键词是兜底。
  if (cta) {
    type = 'cta';
    payload = { text: cta.text, keyword: cta.keyword };
    score = 95;
  } else if (asset && b.dur >= 2.1) {
    type = asset.asset.kind === 'video' ? 'asset_video' : 'asset_image';
    payload = { src: asset.asset.rel, tags: asset.tags };
    score = 82 + Math.min(10, asset.score);
    usedAssets.add(asset.asset.rel);
  } else if (cmp) {
    type = 'compare';
    payload = { left: cmp.left, right: cmp.right };
    score = 86;
  } else if (nums.length) {
    type = 'num';
    payload = { value: nums[0].value, label: condense(text, 12) };
    score = 80;
  } else if (ord) {
    type = 'index';
    payload = { n: ord.n, text: condense(text.replace(new RegExp(`第[${CN}0-9][个点条](就是)?`), ''), 14) };
    score = 76;
  } else if (list) {
    type = 'list';
    payload = { items: list.items };
    score = 74;
  } else if (isQuote(text)) {
    type = 'quote';
    payload = { text: condense(text, 16) };
    score = 60;
  } else if (clean(text).replace(/[，,。！？、\s]/g, '').length >= 9) {
    type = 'kw';
    payload = { text: condense(text, 14) };
    score = 34;
  }

  // 开头 6 秒是完播率的命门：钩子句值得优先上画面
  if (type && b.s < 6) score += 18;

  if (type) candidates.push({ i, s: b.s, e: b.e, type, score, payload, text });
}

// ---------- 选点（类型配额 + 时间不重叠）----------
/**
 * q4：v1.0 纯按分数贪心，素材分高就把 3 条额度全占了，序数镜头和数字镜头全被挤掉。
 * 改为**按类型配额**，先保「每种都有」，再用剩余额度按分数补。
 */
const QUOTA = { cta: 1, asset_video: maxAssets, asset_image: maxAssets, compare: 2, num: 3, index: 3, list: 2, quote: 2, kw: 4 };

candidates.sort((a, b) => b.score - a.score || a.s - b.s);
const chosen = [];
const typeCount = {};
let covered = 0;
const coveredTarget = duration * Math.min(0.72, Math.max(0.35, coverageTarget));
const isAsset = (t) => t === 'asset_video' || t === 'asset_image';

function canPlace(c) {
  for (const x of chosen) if (c.s < x.e + 0.5 && c.e > x.s - 0.5) return false;
  if (isAsset(c.type)) {
    let n = 0;
    for (const x of chosen) {
      if (isAsset(x.type)) {
        n++;
        if (Math.abs(x.s - c.s) < assetGap) return false;
      }
    }
    if (n >= maxAssets) return false;
  }
  return true;
}

for (const c of candidates) {
  if (covered >= coveredTarget) break;
  const q = QUOTA[c.type] != null ? QUOTA[c.type] : 2;
  if ((typeCount[c.type] || 0) >= q) continue;
  if (!canPlace(c)) continue;
  const t1 = Math.min(c.e, c.s + maxBeat);
  if (t1 - c.s < minBeat) continue;
  chosen.push({ ...c, t0: c.s, t1 });
  typeCount[c.type] = (typeCount[c.type] || 0) + 1;
  covered += t1 - c.s;
}

chosen.sort((a, b) => a.t0 - b.t0);

// ---------- 合成连续 timeline ----------
/**
 * 🔴 三档版式（主理人 2026-11-01 22:58 明确）：
 *   普通动效**就浮在原视频上面**，人物不动；只有「需要大面积展示或表达」的才把人物缩小。
 *   —— 我第一版做成了「有画面就缩」，方向错了，这里按「占屏面积」重新分级。
 *
 * light：关键词 / 金句 / 数字 / CTA —— 局部漂浮，人物保持全屏
 * heavy：对比两栏 / 清单 / 序号卡 / 素材图与录屏 —— 需要整块画布，人物缩到角落
 */
const WEIGHT = {
  kw: 'light',
  quote: 'light',
  num: 'light',
  cta: 'light',
  index: 'heavy',
  list: 'heavy',
  compare: 'heavy',
  asset_image: 'heavy',
  asset_video: 'heavy',
};
const weightOf = (t) => WEIGHT[t] || 'light';

const merged = [];
for (const c of chosen) {
  const last = merged[merged.length - 1];
  if (last && c.t0 - last.t1 < 1.2) {
    last.t1 = Math.max(last.t1, c.t1);
    if (c.score > last.score) {
      last.shot = { type: c.type, ...c.payload };
      last.score = c.score;
    }
  } else {
    merged.push({ t0: c.t0, t1: c.t1, shot: { type: c.type, ...c.payload }, score: c.score, text: c.text });
  }
}

const tailGuard = Math.max(0, duration - 1.2);
for (const b of merged) if (b.t1 > tailGuard && b.t0 < tailGuard) b.t1 = tailGuard;

let flip = 0;
const timeline = [];
let cursor = 0;
for (const b of merged) {
  if (b.t1 - b.t0 < 1.0) continue;
  if (b.t0 > cursor + 0.25) timeline.push({ t0: +cursor.toFixed(3), t1: +b.t0.toFixed(3), layout: 'full', shot: null });
  const w = weightOf(b.shot.type);
  // 不缩人的段：layout 仍是 full，但 shot 存在 —— 渲染端据此出「漂浮层」而不是主画面
  const layout = w === 'light' ? 'full' : flip++ % 2 === 0 ? 'pip_round' : 'pip_square';
  timeline.push({ t0: +b.t0.toFixed(3), t1: +b.t1.toFixed(3), layout, weight: w, shot: b.shot });
  cursor = b.t1;
}
if (cursor < duration - 0.2) timeline.push({ t0: +cursor.toFixed(3), t1: +duration.toFixed(3), layout: 'full', shot: null });

const sumOf = (f) => timeline.filter(f).reduce((s, x) => s + (x.t1 - x.t0), 0);
const floatSec = sumOf((x) => x.layout === 'full' && x.shot); // 漂浮动效（人物全屏）
const pipSec = sumOf((x) => x.layout !== 'full'); // 缩小人物（大面积展示）
const animSec = floatSec + pipSec;
const pureSec = sumOf((x) => x.layout === 'full' && !x.shot);

// ---------- 输出 ----------
const plan = {
  _meta: {
    generatedBy: 'plan_director.js',
    version: '1.2.0',
    generatedAt: new Date().toISOString(),
    duration: +duration.toFixed(3),
    fps: FPS,
    width: 720,
    height: 1280,
    productLine: line,
    asrSource: path.basename(asrPath),
    stats: {
      blocks: blocks.length,
      beats: timeline.filter((x) => x.shot).length,
      // floatSec = 漂浮动效（人物全屏），pipSec = 人物缩小的大面积展示，pureSec = 纯口播
      floatSec: +floatSec.toFixed(2),
      pipSec: +pipSec.toFixed(2),
      pureSec: +pureSec.toFixed(2),
      animSec: +animSec.toFixed(2),
      animRatio: +(animSec / duration).toFixed(3),
      pipRatio: +(pipSec / duration).toFixed(3),
      assets: timeline.filter((x) => x.shot && isAsset(x.shot.type)).length,
      byType: timeline
        .filter((x) => x.shot)
        .reduce((m, x) => {
          m[x.shot.type] = (m[x.shot.type] || 0) + 1;
          return m;
        }, {}),
    },
  },
  timeline: timeline.map((x) => ({
    ...x,
    t0: +x.t0.toFixed(3),
    t1: +x.t1.toFixed(3),
    from: Math.round(x.t0 * FPS),
    durFrames: Math.max(1, Math.round((x.t1 - x.t0) * FPS)),
  })),
};

// ---------- 分镜表 ----------
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const descOf = (sh) => {
  if (!sh) return '';
  switch (sh.type) {
    case 'asset_image':
    case 'asset_video':
      return sh.src;
    case 'num':
      return `${sh.value} · ${sh.label || ''}`;
    case 'list':
      return (sh.items || []).join(' / ');
    case 'compare':
      return `${sh.left} ≠ ${sh.right}`;
    case 'index':
      return `0${sh.n} ${sh.text}`;
    case 'cta':
      return `${sh.text}${sh.keyword ? ' 【' + sh.keyword + '】' : ''}`;
    default:
      return sh.text || '';
  }
};

console.log('\n=== 导演分镜表 ===');
console.log('时间            时长  形态          镜头          内容');
console.log('-'.repeat(102));
for (const t of plan.timeline) {
  const form = t.layout === 'full' ? (t.shot ? '全屏+漂浮' : '全屏') : t.layout === 'pip_round' ? '圆窗+大画面' : '圆角方+大画面';
  console.log(
    `${fmt(t.t0)}–${fmt(t.t1)}`.padEnd(16) +
      `${(t.t1 - t.t0).toFixed(1)}s`.padEnd(6) +
      form.padEnd(14) +
      (t.shot ? t.shot.type : '—').padEnd(14) +
      descOf(t.shot).slice(0, 46)
  );
}
console.log('-'.repeat(102));
const st = plan._meta.stats;
console.log(
  `镜头 ${st.beats} 个 · 漂浮 ${st.floatSec}s + 缩人 ${st.pipSec}s = 有画面 ${st.animSec}s / ${duration.toFixed(1)}s = ${(st.animRatio * 100).toFixed(0)}%` +
    `（纯口播 ${st.pureSec}s）`
);
console.log('类型分布：' + Object.entries(st.byType).map(([k, v]) => `${k}×${v}`).join('  '));
if (st.animRatio < 0.3) console.warn('⚠️  有画面比例偏低（<30%），成片会显得单调：放宽 --coverage 或补素材');
if (st.pipRatio > 0.6) console.warn('⚠️  缩人段落超过 60%，人物露脸太少（大片感会盖过人味）：减少 heavy 类镜头');

if (dry) {
  console.log('\n--dry：只出分镜表，未写文件');
  process.exit(0);
}

fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(plan, null, 1), 'utf8');
const md5 = crypto.createHash('md5').update(fs.readFileSync(outPath)).digest('hex').slice(0, 12);
fs.writeFileSync(
  outPath.replace(/\.json$/i, '') + '.meta.json',
  JSON.stringify({ _source: 'plan_director.js', planMd5: md5, generatedAt: plan._meta.generatedAt }, null, 1),
  'utf8'
);
console.log(`\nOK ${outPath}（md5 ${md5}）`);
