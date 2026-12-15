#!/usr/bin/env node
'use strict';
/**
 * asr_full.js —— 长素材 ASR 全量转写（自动分段 + 时间戳重映射 + 边界去重）
 * （muzi 剪辑内核 · 2026-11-01 立 · muzi-edit 与 production-edition 共用，必须逐字节一致）
 *
 * ⭐ 解决什么
 *   apiz 的 `tasks get` 返回里 `data.output_params` 有个 **64KB 硬截断**（约覆盖到 210–215s），
 *   素材一超这个长度，后半段的时间戳就整块没了。此前只能靠人手切一段音频补转再拼接
 *   （2026-11-01 的 sample_clip = 301s，手工切了 210–301s），换个素材还得再切一次，必错。
 *
 * ⭐ 本脚本的规矩
 *   · **每段 ≤ `--chunk` 秒（默认 130）**：留足余量，不赌截断点；
 *   · **段内时间戳 + 段起点 = 全局时间戳**（毫秒整数，与 volcengine 原始口径一致）；
 *   · **边界去重**：切点可能落在句子中间，前后两段各转出半句 —— 按「文本互相包含且 ≥4 字」删短的；
 *   · **输出结构与 `apiz tasks get` 完全一致**（`{result:{utterances:[{start_time,end_time,text,words}]}}`），
 *     下游 `plan_cut_by_words.js` / `asr_to_ass.js` 不用改一行。
 *
 * 用法
 *   node asr_full.js --in sample_clip.MP4 --out raw_asr.json
 *   node asr_full.js --in sample_clip.MP4 --out raw_asr.json --chunk 120 --keep
 *   node asr_full.js --in sample_clip.MP4 --out raw_asr.json --dry-run     # 只看分段计划，不花钱
 *
 * 前置
 *   · apiz 余额 ≥10 元（`apiz account balance`）；识别 2 积分/分钟
 *   · 密钥从 `~/.config/apiz/config.toml` 的 `api_key` 读，**任何输出都不打印明文**
 *
 * 退出码：0 成功；2 参数错；3 素材无音轨；4 余额/鉴权失败；5 任一段转写失败
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const { execFileSync, execSync } = require('child_process');
const { FFMPEG, FFPROBE, run, capture } = require('./_ff.js');

// ---------------- 参数 ----------------
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const k = process.argv[i];
  if (!k.startsWith('--')) continue;
  const key = k.slice(2);
  const v = process.argv[i + 1];
  if (v && !v.startsWith('--')) { args[key] = v; i++; } else { args[key] = true; }
}
const need = ['in', 'out'];
for (const k of need) if (!args[k]) { console.error('ERR 缺 --' + k); process.exit(2); }

const SRC = path.resolve(args['in']);
const OUT = path.resolve(args['out']);
const CHUNK = Number(args['chunk'] || 130);          // 单段秒数（务必 <150，64KB 截断 ≈212s 但低语速会更早）
const OVERLAP = Number(args['overlap'] || 0);        // 段间重叠秒数（默认 0；切在句中时靠文本去重兜）
const FOLDER = String(args['folder'] || 'muzi-asr');
const MODEL = String(args['model'] || 'volcengine/speech-to-text/bigmodel-v2');
const WORKDIR = args['workdir'] ? path.resolve(args['workdir'])
  : path.join(path.dirname(OUT), 'asrchunks');
const DRY = !!args['dry-run'];
const KEEP = !!args['keep'];
const APIZ = args['apiz'] ? String(args['apiz']) : null;

const log = (...a) => console.log(...a);

// ---------------- 工具 ----------------
function probeDuration(file) {
  const out = capture(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', file]).trim();
  const d = parseFloat(out);
  if (!isFinite(d) || d <= 0) throw new Error('读不到时长：' + out);
  return d;
}

function hasAudio(file) {
  const out = capture(FFPROBE, ['-v', 'error', '-select_streams', 'a', '-show_entries',
    'stream=index', '-of', 'csv=p=0', file]).trim();
  return out.length > 0;
}

/** 从 ~/.config/apiz/config.toml 读 key（不打印明文） */
function readApiKey() {
  const cands = [
    process.env.APIZ_API_KEY,
    path.join(os.homedir(), '.config', 'apiz', 'config.toml'),
  ].filter(Boolean);
  for (const c of cands) {
    if (c === process.env.APIZ_API_KEY) return c;
    if (!fs.existsSync(c)) continue;
    const txt = fs.readFileSync(c, 'utf8');
    const m = txt.match(/^\s*api_key\s*=\s*"([^"]+)"/m);
    if (m) return m[1];
  }
  return null;
}

const API_KEY = readApiKey();

function postJson(host, pathname, body, headers) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request({
      host, path: pathname, method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        Authorization: 'Bearer ' + API_KEY,
      }, headers || {}),
      timeout: 60000,
    }, (res) => {
      let buf = '';
      res.on('data', (d) => { buf += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); }
        catch (e) { reject(new Error('HTTP ' + res.statusCode + ' 非 JSON：' + buf.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.write(data);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** apiz CLI（upload / generate），捕获 stdout+stderr，返回合并文本 */
function apizCli(argv) {
  const bin = APIZ || 'apiz';
  try {
    const r = execFileSync(bin, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 600000 });
    return String(r || '');
  } catch (e) {
    const msg = [e.stdout, e.stderr].filter(Boolean).join('\n');
    throw new Error('apiz ' + argv[0] + ' 失败：' + String(msg || e.message).slice(0, 400));
  }
}

function pickUploadUrl(txt) {
  // 兼容 public_url / url / data.url 几种返回形态
  const keys = ['public_url', 'publicUrl', 'url'];
  for (const k of keys) {
    const re = new RegExp('"' + k + '"\\s*:\\s*"([^"]+)"');
    const m = txt.match(re);
    if (m) return m[1];
  }
  const m = txt.match(/https?:\/\/[^\s"'\\]+/);
  return m ? m[0] : null;
}

function pickTaskId(txt) {
  const m = txt.match(/"task_id"\s*:\s*"([^"]+)"/) ||
    txt.match(/"taskId"\s*:\s*"([^"]+)"/) ||
    txt.match(/task_id["'\s:]+([A-Za-z0-9_-]{8,})/);
  return m ? m[1] : null;
}

/** 拉任务结果（apiz 502 间歇，read 类必须重试） */
async function fetchTask(taskId, tries = 5) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      const j = await postJson('api.apiz.ai', '/api/v2/tasks/info', { task_id: taskId });
      if (j && (j.data || j.result || j.status)) return j;
      last = new Error('返回无 data/status：' + JSON.stringify(j).slice(0, 160));
    } catch (e) { last = e; }
    await sleep(1200 * (i + 1));
  }
  throw last || new Error('tasks/info 连续失败');
}

/** 从任务返回里取 utterances（output_params 是 JSON 字符串） */
function extractUtterances(j) {
  const d = j.data || j;
  let op = d.output_params || d.outputParams || (j.result && j.result.output_params);
  if (typeof op === 'string') {
    try { op = JSON.parse(op); } catch (e) {
      // 截断的 JSON：用正则捞 utterances 段
      const m = op.match(/"utterances"\s*:\s*(\[[\s\S]*)/);
      if (!m) throw new Error('output_params 解析失败且无 utterances');
      op = { utterances: JSON.parse(balanceArray(m[1])) };
    }
  }
  const utts = (op && (op.utterances || (op.result && op.result.utterances))) || d.utterances || [];
  return utts;
}

/** 把可能被截断的 JSON 数组补成合法（保守：逐项尝试） */
function balanceArray(s) {
  let depth = 0, inStr = false, esc = false, lastGood = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') { depth--; if (depth === 0) { lastGood = i; break; } }
  }
  if (lastGood > 0) return s.slice(0, lastGood + 1);
  // 兜底：截到最后一个完整的 }，再补 ]
  const cut = s.lastIndexOf('}');
  return cut > 0 ? s.slice(0, cut + 1) + ']' : s + ']';
}

/** 文本互含去重（切点落在句中时前后各出半句） */
function dedupeBoundary(prev, cur) {
  if (!prev.length || !cur.length) return cur;
  const a = prev[prev.length - 1].text.replace(/\s/g, '');
  for (let k = 0; k < Math.min(3, cur.length); k++) {
    const b = cur[k].text.replace(/\s/g, '');
    if (a.length < 4 || b.length < 4) continue;
    if (a.includes(b)) { cur.splice(k, 1); return cur; }   // 前段那句更长，删后段的半句
    if (b.includes(a)) { prev.pop(); return cur; }         // 后段那句更长，删前段的半句
  }
  return cur;
}

// ---------------- 主流程 ----------------
(async () => {
  if (!fs.existsSync(SRC)) { console.error('ERR 找不到：' + SRC); process.exit(2); }
  if (!hasAudio(SRC)) {
    console.error('ERR 素材没有音轨（退出码 3）—— 抽音频/ASR/整条口播链路都不适用，别白跑。');
    process.exit(3);
  }
  const dur = probeDuration(SRC);
  const n = Math.max(1, Math.ceil(dur / CHUNK));
  const plan = [];
  for (let i = 0; i < n; i++) {
    const s = i * CHUNK;
    const e = Math.min(dur, s + CHUNK + OVERLAP);
    plan.push({ i, s: +s.toFixed(3), e: +e.toFixed(3), d: +(e - s).toFixed(3) });
  }

  log('素材 ' + path.basename(SRC) + '｜时长 ' + dur.toFixed(2) + 's｜分 ' + n + ' 段（每段 ≤' + CHUNK + 's）');
  plan.forEach((p) => log('  段' + p.i + '  ' + p.s.toFixed(2) + ' – ' + p.e.toFixed(2) + '  (' + p.d.toFixed(2) + 's)'));

  if (DRY) { log('\n--dry-run：未抽音频、未上传、未计费。'); process.exit(0); }

  if (!API_KEY) {
    console.error('ERR 读不到 apiz api_key（~/.config/apiz/config.toml 或环境变量 APIZ_API_KEY）');
    process.exit(4);
  }

  fs.mkdirSync(WORKDIR, { recursive: true });

  const merged = [];
  for (const p of plan) {
    const wav = path.join(WORKDIR, 'seg_' + String(p.i).padStart(2, '0') + '.mp3');
    log('\n[段' + p.i + '] 抽音频 → ' + path.basename(wav));
    run(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error',
      '-ss', String(p.s), '-t', String(p.d), '-i', SRC,
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '64k', wav]);

    const upOut = apizCli(['upload', wav, '--folder', FOLDER]);
    const url = pickUploadUrl(upOut);
    if (!url) throw new Error('上传没拿到 url：' + upOut.slice(0, 200));
    log('      上传 OK');

    const genOut = apizCli(['generate', 'transcribe',
      '--params', JSON.stringify({ audio_url: url, show_utterances: true }),
      '--model', MODEL, '--wait']);
    let taskId = pickTaskId(genOut);
    if (!taskId) throw new Error('generate 没拿到 task_id：' + genOut.slice(0, 300));
    log('      task ' + taskId.slice(0, 12) + '… 已受理，拉结果');

    const j = await fetchTask(taskId);
    const utts = extractUtterances(j);
    if (!utts.length) throw new Error('段' + p.i + ' 没有 utterances（需 show_utterances=true）');

    // 段内时间戳 + 段起点 → 全局
    const off = Math.round(p.s * 1000);
    const mapped = utts.map((u) => ({
      start_time: u.start_time + off,
      end_time: u.end_time + off,
      text: u.text,
      words: (u.words || []).map((w) => ({
        start_time: w.start_time + off,
        end_time: w.end_time + off,
        text: w.text,
        confidence: w.confidence || 0,
      })),
    }));

    const before = merged.length ? merged[merged.length - 1].text : '';
    const cleaned = dedupeBoundary(merged, mapped);
    if (cleaned !== mapped) log('      边界去重：删 1 句（前段「' + before.slice(-14) + '」与后段首句重叠）');
    merged.push(...cleaned);
    log('      ' + mapped.length + ' 句 / ' +
      mapped.reduce((a, u) => a + (u.words || []).length, 0) + ' 字，累计 ' + merged.length + ' 句');

    if (!KEEP) { try { fs.unlinkSync(wav); } catch (e) { /* ignore */ } }
  }

  // 合并后全局校验：单调递增（防止段偏移算错）
  let prevEnd = -1, badSeq = 0;
  for (const u of merged) {
    if (u.start_time < prevEnd - 50) badSeq++;
    prevEnd = u.end_time;
  }

  const wordsTotal = merged.reduce((a, u) => a + (u.words || []).length, 0);
  const out = {
    result: { utterances: merged },
    _meta: {
      _source: 'asr_full',
      _engine: 'asr_full',
      _generatedAt: new Date().toISOString(),
      _src: SRC,
      _duration: +dur.toFixed(3),
      _chunk: CHUNK,
      _segments: plan,
      _model: MODEL,
      _utts: merged.length,
      _words: wordsTotal,
      _orderWarnings: badSeq,
    },
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');

  log('\n完成 → ' + OUT);
  log('  ' + merged.length + ' 句 / ' + wordsTotal + ' 字 / 覆盖 ' +
    (merged.length ? (merged[merged.length - 1].end_time / 1000).toFixed(1) : '0') + 's（素材 ' + dur.toFixed(1) + 's）');
  if (badSeq) {
    log('  ⚠️  有 ' + badSeq + ' 处时间戳非单调 —— 段偏移可能算错，先 `--dry-run` 复核分段再重跑。');
  }
  if (!KEEP) log('  中间音频已清理（要留加 --keep）');
})().catch((e) => {
  console.error('FAIL ' + e.message);
  process.exit(5);
});
